import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { unsubscribeTokens } from '@/server/db/schema/portal';
import { clientContacts, clients, type ClientLocale } from '@/server/db/schema/clients';
import { consentRecords } from '@/server/db/schema/consents';
import { getStudioSettings } from '@/server/settings/repo';
import { getTodayDateString } from '@/server/consents/schema';
import { audit } from '@/server/audit';
import { recordTimelineEvent } from '@/server/timeline/service';
import { logger } from '@/server/log';
import { generateUuidV7 } from '@/lib/id';
import {
  UNSUBSCRIBE_TOKEN_PURPOSE,
  decryptPortalToken,
  encryptPortalToken,
  generatePortalToken,
  hashPortalToken,
} from './token';

const MAX_UNSUBSCRIBE_TOKEN_LENGTH = 256;

export interface UnsubscribeTokenRecord {
  id: string;
  rawToken: string;
  tokenHash: string;
}

export interface UnsubscribeConfirmationInfo {
  valid: boolean;
  studioName: string;
  alreadyWithdrawn: boolean;
  locale?: ClientLocale;
}

export type ConfirmUnsubscribeResult =
  | { status: 'invalid' }
  | {
      status: 'withdrawn';
      alreadyWithdrawn: boolean;
      contactId: string;
      clientId: string;
      consentRecordId?: string;
      studioName: string;
    };

function normalizeRawToken(rawToken: unknown): string | null {
  if (typeof rawToken !== 'string') {
    return null;
  }
  const trimmed = rawToken.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_UNSUBSCRIBE_TOKEN_LENGTH) {
    return null;
  }
  return trimmed;
}

function isRedactedContactEmail(email: string | null | undefined): boolean {
  if (!email) return true;
  const trimmed = email.trim().toLowerCase();
  return trimmed.length === 0 || trimmed.endsWith('@redacted.local');
}

async function loadStudioSettingsSafe(
  db: DbClient,
): Promise<{ studioName: string; timezone: string }> {
  try {
    const settings = await getStudioSettings(db);
    return {
      studioName: settings.studio_name || 'Photo Studio',
      timezone: settings.timezone || 'UTC',
    };
  } catch {
    return {
      studioName: 'Photo Studio',
      timezone: 'UTC',
    };
  }
}

/**
 * Resolves or lazily mints a 256-bit per-contact marketing unsubscribe token (`unsubscribe_tokens`),
 * encrypting the recoverable token with AES-256-GCM (`'ownlight:unsubscribe-token:v1'`).
 * Contains zero `next/headers` imports for worker bundle compatibility.
 */
export async function getOrCreateUnsubscribeToken(
  db: DbClient,
  contactId: string,
  clientId: string,
): Promise<UnsubscribeTokenRecord> {
  const [existing] = await db
    .select({
      id: unsubscribeTokens.id,
      tokenHash: unsubscribeTokens.tokenHash,
      tokenEncrypted: unsubscribeTokens.tokenEncrypted,
    })
    .from(unsubscribeTokens)
    .where(eq(unsubscribeTokens.contactId, contactId))
    .limit(1);

  if (existing?.tokenEncrypted) {
    try {
      const rawToken = await decryptPortalToken(existing.tokenEncrypted, UNSUBSCRIBE_TOKEN_PURPOSE);
      return {
        id: existing.id,
        rawToken,
        tokenHash: existing.tokenHash,
      };
    } catch {
      // Fall through to rotate unreadable ciphertext
    }
  }

  const rawToken = generatePortalToken();
  const tokenHash = hashPortalToken(rawToken);
  const tokenEncrypted = await encryptPortalToken(rawToken, UNSUBSCRIBE_TOKEN_PURPOSE);
  const now = new Date();

  if (existing) {
    const [updated] = await db
      .update(unsubscribeTokens)
      .set({
        tokenHash,
        tokenEncrypted,
      })
      .where(eq(unsubscribeTokens.id, existing.id))
      .returning({ id: unsubscribeTokens.id, tokenHash: unsubscribeTokens.tokenHash });

    if (!updated) {
      throw new Error('Failed to rotate unsubscribe token record');
    }

    return {
      id: updated.id,
      rawToken,
      tokenHash: updated.tokenHash,
    };
  }

  const [inserted] = await db
    .insert(unsubscribeTokens)
    .values({
      id: generateUuidV7(),
      contactId,
      clientId,
      tokenHash,
      tokenEncrypted,
      createdAt: now,
    })
    .onConflictDoNothing({ target: unsubscribeTokens.contactId })
    .returning({ id: unsubscribeTokens.id, tokenHash: unsubscribeTokens.tokenHash });

  if (inserted) {
    return {
      id: inserted.id,
      rawToken,
      tokenHash: inserted.tokenHash,
    };
  }

  // Concurrent insert won the race — load & decrypt its ciphertext
  const [raced] = await db
    .select({
      id: unsubscribeTokens.id,
      tokenHash: unsubscribeTokens.tokenHash,
      tokenEncrypted: unsubscribeTokens.tokenEncrypted,
    })
    .from(unsubscribeTokens)
    .where(eq(unsubscribeTokens.contactId, contactId))
    .limit(1);

  if (!raced?.tokenEncrypted) {
    throw new Error('Failed to resolve unsubscribe token after concurrent insert');
  }

  const decrypted = await decryptPortalToken(raced.tokenEncrypted, UNSUBSCRIBE_TOKEN_PURPOSE);
  return {
    id: raced.id,
    rawToken: decrypted,
    tokenHash: raced.tokenHash,
  };
}

/**
 * Strictly read-only confirmation lookup for `GET /u/[token]` (ADR-0022 §7).
 * Verifies `sha256(rawToken)`, performs ZERO DB mutations, and returns zero PII.
 */
export async function getUnsubscribeConfirmationInfo(
  rawToken: string,
  db: DbClient = defaultDb,
): Promise<UnsubscribeConfirmationInfo> {
  const { studioName } = await loadStudioSettingsSafe(db);
  const cleanToken = normalizeRawToken(rawToken);
  if (!cleanToken) {
    return { valid: false, studioName, alreadyWithdrawn: false };
  }

  const tokenHash = hashPortalToken(cleanToken);
  const [row] = await db
    .select({
      contactId: unsubscribeTokens.contactId,
      contactEmail: clientContacts.email,
      preferredLocale: clients.preferredLocale,
    })
    .from(unsubscribeTokens)
    .innerJoin(clientContacts, eq(unsubscribeTokens.contactId, clientContacts.id))
    .innerJoin(clients, eq(unsubscribeTokens.clientId, clients.id))
    .where(eq(unsubscribeTokens.tokenHash, tokenHash))
    .limit(1);

  if (!row || isRedactedContactEmail(row.contactEmail)) {
    return { valid: false, studioName, alreadyWithdrawn: false };
  }

  const [latestConsent] = await db
    .select({ status: consentRecords.status })
    .from(consentRecords)
    .where(
      and(eq(consentRecords.contactId, row.contactId), eq(consentRecords.purpose, 'marketing')),
    )
    .orderBy(
      desc(consentRecords.effectiveOn),
      desc(consentRecords.createdAt),
      desc(consentRecords.id),
    )
    .limit(1);

  return {
    valid: true,
    studioName,
    alreadyWithdrawn: latestConsent?.status === 'withdrawn',
    locale: row.preferredLocale,
  };
}

/**
 * Idempotently withdraws marketing consent for a contact identified by a valid `/u/[token]`
 * inside a serializable PostgreSQL transaction (ADR-0022 §7 / GDPR Art. 7(3) / UWG § 7).
 */
export async function confirmUnsubscribeByToken(
  rawToken: string,
  options: { db?: DbClient; now?: Date } = {},
): Promise<ConfirmUnsubscribeResult> {
  const cleanToken = normalizeRawToken(rawToken);
  if (!cleanToken) {
    return { status: 'invalid' };
  }

  const db = options.db ?? defaultDb;
  const now = options.now ?? new Date();
  const tokenHash = hashPortalToken(cleanToken);

  return await db.transaction(
    async (tx) => {
      const [row] = await tx
        .select({
          unsubscribeTokenId: unsubscribeTokens.id,
          contactId: unsubscribeTokens.contactId,
          clientId: unsubscribeTokens.clientId,
          contactEmail: clientContacts.email,
        })
        .from(unsubscribeTokens)
        .innerJoin(clientContacts, eq(unsubscribeTokens.contactId, clientContacts.id))
        .innerJoin(clients, eq(unsubscribeTokens.clientId, clients.id))
        .where(eq(unsubscribeTokens.tokenHash, tokenHash))
        .limit(1);

      if (!row || isRedactedContactEmail(row.contactEmail)) {
        return { status: 'invalid' };
      }

      const { studioName, timezone: studioTimezone } = await loadStudioSettingsSafe(tx);
      const todayInStudio = getTodayDateString(studioTimezone, now);

      await tx
        .update(unsubscribeTokens)
        .set({ lastUsedAt: now })
        .where(eq(unsubscribeTokens.id, row.unsubscribeTokenId));

      const [latestConsent] = await tx
        .select({
          status: consentRecords.status,
          effectiveOn: consentRecords.effectiveOn,
          createdAt: consentRecords.createdAt,
        })
        .from(consentRecords)
        .where(
          and(eq(consentRecords.contactId, row.contactId), eq(consentRecords.purpose, 'marketing')),
        )
        .orderBy(
          desc(consentRecords.effectiveOn),
          desc(consentRecords.createdAt),
          desc(consentRecords.id),
        )
        .limit(1);

      if (latestConsent?.status === 'withdrawn') {
        return {
          status: 'withdrawn',
          alreadyWithdrawn: true,
          contactId: row.contactId,
          clientId: row.clientId,
          studioName,
        };
      }

      // Clamp effectiveOn >= latestConsent.effectiveOn and enforce strictly monotonic createdAt
      // so self-service / RFC 8058 withdrawals unconditionally supersede prior grants across
      // positive-UTC-offset midnight crossings, westward timezone shifts, and clock skew.
      const effectiveOn =
        latestConsent && latestConsent.effectiveOn > todayInStudio
          ? latestConsent.effectiveOn
          : todayInStudio;
      const recordCreatedAt =
        latestConsent && latestConsent.createdAt >= now
          ? new Date(latestConsent.createdAt.getTime() + 1)
          : now;

      const [inserted] = await tx
        .insert(consentRecords)
        .values({
          id: generateUuidV7(),
          contactId: row.contactId,
          purpose: 'marketing',
          status: 'withdrawn',
          effectiveOn,
          method: 'unsubscribe_link',
          scope: null,
          evidenceNote: null,
          recordedByActorType: 'token',
          recordedByActorId: row.unsubscribeTokenId,
          createdAt: recordCreatedAt,
        })
        .returning({ id: consentRecords.id });

      if (!inserted) {
        throw new Error('Failed to append consent withdrawal record');
      }

      await audit(
        {
          actorType: 'token',
          actorId: row.unsubscribeTokenId,
          action: 'consent.withdrawn',
          targetType: 'consent_record',
          targetId: inserted.id,
          outcome: 'success',
          metadata: {
            contact_id: row.contactId,
            purpose: 'marketing',
            method: 'unsubscribe_link',
          },
        },
        tx,
      );

      await recordTimelineEvent(tx, {
        clientId: row.clientId,
        type: 'consent.withdrawn',
        occurredAt: now,
        actorType: 'token',
        actorId: row.unsubscribeTokenId,
        subjectType: 'consent_record',
        subjectId: inserted.id,
        data: {
          purpose: 'marketing',
        },
      });

      logger.info(
        {
          contactId: row.contactId,
          purpose: 'marketing',
          status: 'withdrawn',
          method: 'unsubscribe_link',
        },
        'Marketing consent withdrawn via unsubscribe token',
      );

      return {
        status: 'withdrawn',
        alreadyWithdrawn: false,
        contactId: row.contactId,
        clientId: row.clientId,
        consentRecordId: inserted.id,
        studioName,
      };
    },
    { isolationLevel: 'serializable' },
  );
}
