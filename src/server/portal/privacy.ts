import 'server-only';
import { eq, and, inArray, asc, gte, count } from 'drizzle-orm';
import type { DbClient } from '@/server/db/client';
import {
  portalLinks,
  portalMagicLinkTokens,
  portalSessions,
  portalMessages,
  unsubscribeTokens,
} from '@/server/db/schema/portal';
import { projects } from '@/server/db/schema/projects';
import type { ExportProvider, ExportSubject } from '@/server/privacy/export/types';
import type { ErasureProvider, ErasureSubject } from '@/server/privacy/erasure/types';
import type { ActivityProvider } from '@/server/clients/activity';

export const PORTAL_THIRD_PARTY_RIGHTS_NOTICE =
  'Art. 15(4) GDPR / Art. 15 Abs. 4 DSGVO: Messages mentioning third parties may require redaction before external sharing.';

function toIsoOrNull(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function getRowCount(rows: readonly { count: number }[]): number {
  const first = rows[0];
  return first ? first.count : 0;
}

export interface FormattedPortalLinkExport {
  record_type: 'portal_link';
  id: string;
  project_id: string;
  project_title: string | null;
  is_enabled: boolean;
  magic_link_enabled: boolean;
  expires_at: string | null;
  revoked_at: string | null;
  last_accessed_at: string | null;
  last_invited_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FormattedPortalMessageExport {
  record_type: 'portal_message';
  id: string;
  project_id: string;
  project_title: string | null;
  author_role: string;
  body: string;
  read_by_owner_at: string | null;
  read_by_client_at: string | null;
  third_party_rights_notice: string;
  created_at: string;
}

export interface FormattedPortalMagicLinkTokenExport {
  record_type: 'portal_magic_link_token';
  id: string;
  portal_link_id: string;
  project_id: string | null;
  project_title: string | null;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
}

export interface FormattedPortalSessionExport {
  record_type: 'portal_session';
  id: string;
  portal_link_id: string;
  project_id: string;
  project_title: string | null;
  expires_at: string;
  max_expires_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  created_at: string;
}

export interface FormattedUnsubscribeTokenExport {
  record_type: 'unsubscribe_token';
  id: string;
  last_used_at: string | null;
  created_at: string;
}

export type FormattedPortalExportItem =
  | FormattedPortalLinkExport
  | FormattedPortalMessageExport
  | FormattedPortalMagicLinkTokenExport
  | FormattedPortalSessionExport
  | FormattedUnsubscribeTokenExport;

/**
 * Zero-exemption DSAR Export Provider for all 5 E9 client portal tables
 * (TASK-0108 / GDPR Art. 15 / ADR-0022 §9).
 *
 * Strictly isolates `portal_messages`, `portal_magic_link_tokens`, `portal_sessions`,
 * and `unsubscribe_tokens` to `contactId = subject.contactId` when `subject.kind === 'contact'`.
 * Strictly omits `token_hash`, `token_encrypted`, `session_token_hash`,
 * `request_ip_anonymized`, and `sender_ip_anonymized`.
 *
 * Contains zero transitive `next/headers` imports for worker bundle parity.
 */
export const portalExportProvider: ExportProvider = {
  id: 'portal',
  category: 'client_portal',
  coveredTables: [
    'portal_links',
    'portal_messages',
    'portal_magic_link_tokens',
    'portal_sessions',
    'unsubscribe_tokens',
  ] as const,
  subjectKinds: ['client', 'contact'] as const,

  collect: async (subject: ExportSubject, tx: DbClient): Promise<FormattedPortalExportItem[]> => {
    if (subject.kind === 'lead') {
      return [];
    }

    const isContactScoped = subject.kind === 'contact';

    const linkRows = await tx
      .select({
        id: portalLinks.id,
        projectId: portalLinks.projectId,
        isEnabled: portalLinks.isEnabled,
        magicLinkEnabled: portalLinks.magicLinkEnabled,
        expiresAt: portalLinks.expiresAt,
        revokedAt: portalLinks.revokedAt,
        lastAccessedAt: portalLinks.lastAccessedAt,
        lastInvitedAt: portalLinks.lastInvitedAt,
        createdAt: portalLinks.createdAt,
        updatedAt: portalLinks.updatedAt,
      })
      .from(portalLinks)
      .where(eq(portalLinks.clientId, subject.clientId))
      .orderBy(asc(portalLinks.createdAt));

    const messageFilter = isContactScoped
      ? and(
          eq(portalMessages.clientId, subject.clientId),
          eq(portalMessages.contactId, subject.contactId),
        )
      : eq(portalMessages.clientId, subject.clientId);

    const messageRows = await tx
      .select({
        id: portalMessages.id,
        projectId: portalMessages.projectId,
        authorRole: portalMessages.authorRole,
        body: portalMessages.body,
        readByOwnerAt: portalMessages.readByOwnerAt,
        readByClientAt: portalMessages.readByClientAt,
        createdAt: portalMessages.createdAt,
      })
      .from(portalMessages)
      .where(messageFilter)
      .orderBy(asc(portalMessages.createdAt));

    const magicLinkFilter = isContactScoped
      ? and(
          eq(portalMagicLinkTokens.clientId, subject.clientId),
          eq(portalMagicLinkTokens.contactId, subject.contactId),
        )
      : eq(portalMagicLinkTokens.clientId, subject.clientId);

    const magicLinkRows = await tx
      .select({
        id: portalMagicLinkTokens.id,
        portalLinkId: portalMagicLinkTokens.portalLinkId,
        expiresAt: portalMagicLinkTokens.expiresAt,
        consumedAt: portalMagicLinkTokens.consumedAt,
        createdAt: portalMagicLinkTokens.createdAt,
      })
      .from(portalMagicLinkTokens)
      .where(magicLinkFilter)
      .orderBy(asc(portalMagicLinkTokens.createdAt));

    const sessionFilter = isContactScoped
      ? and(
          eq(portalSessions.clientId, subject.clientId),
          eq(portalSessions.contactId, subject.contactId),
        )
      : eq(portalSessions.clientId, subject.clientId);

    const sessionRows = await tx
      .select({
        id: portalSessions.id,
        portalLinkId: portalSessions.portalLinkId,
        projectId: portalSessions.projectId,
        expiresAt: portalSessions.expiresAt,
        maxExpiresAt: portalSessions.maxExpiresAt,
        lastSeenAt: portalSessions.lastSeenAt,
        revokedAt: portalSessions.revokedAt,
        createdAt: portalSessions.createdAt,
      })
      .from(portalSessions)
      .where(sessionFilter)
      .orderBy(asc(portalSessions.createdAt));

    const unsubscribeFilter = isContactScoped
      ? and(
          eq(unsubscribeTokens.clientId, subject.clientId),
          eq(unsubscribeTokens.contactId, subject.contactId),
        )
      : eq(unsubscribeTokens.clientId, subject.clientId);

    const unsubscribeRows = await tx
      .select({
        id: unsubscribeTokens.id,
        lastUsedAt: unsubscribeTokens.lastUsedAt,
        createdAt: unsubscribeTokens.createdAt,
      })
      .from(unsubscribeTokens)
      .where(unsubscribeFilter)
      .orderBy(asc(unsubscribeTokens.createdAt));

    if (
      linkRows.length === 0 &&
      messageRows.length === 0 &&
      magicLinkRows.length === 0 &&
      sessionRows.length === 0 &&
      unsubscribeRows.length === 0
    ) {
      return [];
    }

    const linkProjectMap = new Map<string, string>();
    for (const l of linkRows) {
      linkProjectMap.set(l.id, l.projectId);
    }

    const projectIds = Array.from(
      new Set([
        ...linkRows.map((l) => l.projectId),
        ...messageRows.map((m) => m.projectId),
        ...sessionRows.map((s) => s.projectId),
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

    const formattedLinks: FormattedPortalLinkExport[] = linkRows.map((l) => ({
      record_type: 'portal_link',
      id: l.id,
      project_id: l.projectId,
      project_title: projectMap.get(l.projectId) ?? null,
      is_enabled: l.isEnabled,
      magic_link_enabled: l.magicLinkEnabled,
      expires_at: toIsoOrNull(l.expiresAt),
      revoked_at: toIsoOrNull(l.revokedAt),
      last_accessed_at: toIsoOrNull(l.lastAccessedAt),
      last_invited_at: toIsoOrNull(l.lastInvitedAt),
      created_at: l.createdAt.toISOString(),
      updated_at: l.updatedAt.toISOString(),
    }));

    const formattedMessages: FormattedPortalMessageExport[] = messageRows.map((m) => ({
      record_type: 'portal_message',
      id: m.id,
      project_id: m.projectId,
      project_title: projectMap.get(m.projectId) ?? null,
      author_role: m.authorRole,
      body: m.body,
      read_by_owner_at: toIsoOrNull(m.readByOwnerAt),
      read_by_client_at: toIsoOrNull(m.readByClientAt),
      third_party_rights_notice: PORTAL_THIRD_PARTY_RIGHTS_NOTICE,
      created_at: m.createdAt.toISOString(),
    }));

    const formattedMagicLinks: FormattedPortalMagicLinkTokenExport[] = magicLinkRows.map((t) => {
      const projId = linkProjectMap.get(t.portalLinkId) ?? null;
      return {
        record_type: 'portal_magic_link_token',
        id: t.id,
        portal_link_id: t.portalLinkId,
        project_id: projId,
        project_title: projId ? (projectMap.get(projId) ?? null) : null,
        expires_at: t.expiresAt.toISOString(),
        consumed_at: toIsoOrNull(t.consumedAt),
        created_at: t.createdAt.toISOString(),
      };
    });

    const formattedSessions: FormattedPortalSessionExport[] = sessionRows.map((s) => ({
      record_type: 'portal_session',
      id: s.id,
      portal_link_id: s.portalLinkId,
      project_id: s.projectId,
      project_title: projectMap.get(s.projectId) ?? null,
      expires_at: s.expiresAt.toISOString(),
      max_expires_at: s.maxExpiresAt.toISOString(),
      last_seen_at: s.lastSeenAt.toISOString(),
      revoked_at: toIsoOrNull(s.revokedAt),
      created_at: s.createdAt.toISOString(),
    }));

    const formattedUnsubscribes: FormattedUnsubscribeTokenExport[] = unsubscribeRows.map((u) => ({
      record_type: 'unsubscribe_token',
      id: u.id,
      last_used_at: toIsoOrNull(u.lastUsedAt),
      created_at: u.createdAt.toISOString(),
    }));

    return [
      ...formattedLinks,
      ...formattedMessages,
      ...formattedMagicLinks,
      ...formattedSessions,
      ...formattedUnsubscribes,
    ];
  },
};

/**
 * Zero-exemption GDPR Art. 17 Erasure Provider for all 5 E9 client portal tables
 * (TASK-0108 / ADR-0022 §9).
 *
 * Registered BEFORE `projectsErasureProvider` so portal links, messages, magic-link tokens,
 * sessions, and unsubscribe tokens are hard-deleted explicitly before parent project deletion.
 * Imposes zero 10-year § 147 AO hold on portal messages or access metadata.
 */
export const portalErasureProvider: ErasureProvider = {
  id: 'portal',
  category: 'client_portal',
  coveredTables: [
    'portal_links',
    'portal_messages',
    'portal_magic_link_tokens',
    'portal_sessions',
    'unsubscribe_tokens',
  ] as const,
  subjectKinds: ['client', 'contact'] as const,

  plan: async (subject: ErasureSubject, tx: DbClient): Promise<number> => {
    if (subject.kind === 'lead') {
      return 0;
    }

    if (subject.kind === 'contact') {
      const msgRows = await tx
        .select({ count: count() })
        .from(portalMessages)
        .where(
          and(
            eq(portalMessages.clientId, subject.clientId),
            eq(portalMessages.contactId, subject.contactId),
          ),
        );
      const sessRows = await tx
        .select({ count: count() })
        .from(portalSessions)
        .where(
          and(
            eq(portalSessions.clientId, subject.clientId),
            eq(portalSessions.contactId, subject.contactId),
          ),
        );
      const magicRows = await tx
        .select({ count: count() })
        .from(portalMagicLinkTokens)
        .where(
          and(
            eq(portalMagicLinkTokens.clientId, subject.clientId),
            eq(portalMagicLinkTokens.contactId, subject.contactId),
          ),
        );
      const unsubRows = await tx
        .select({ count: count() })
        .from(unsubscribeTokens)
        .where(
          and(
            eq(unsubscribeTokens.clientId, subject.clientId),
            eq(unsubscribeTokens.contactId, subject.contactId),
          ),
        );

      return (
        getRowCount(msgRows) +
        getRowCount(sessRows) +
        getRowCount(magicRows) +
        getRowCount(unsubRows)
      );
    }

    const msgRows = await tx
      .select({ count: count() })
      .from(portalMessages)
      .where(eq(portalMessages.clientId, subject.clientId));
    const sessRows = await tx
      .select({ count: count() })
      .from(portalSessions)
      .where(eq(portalSessions.clientId, subject.clientId));
    const magicRows = await tx
      .select({ count: count() })
      .from(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.clientId, subject.clientId));
    const linkRows = await tx
      .select({ count: count() })
      .from(portalLinks)
      .where(eq(portalLinks.clientId, subject.clientId));
    const unsubRows = await tx
      .select({ count: count() })
      .from(unsubscribeTokens)
      .where(eq(unsubscribeTokens.clientId, subject.clientId));

    return (
      getRowCount(msgRows) +
      getRowCount(sessRows) +
      getRowCount(magicRows) +
      getRowCount(linkRows) +
      getRowCount(unsubRows)
    );
  },

  erase: async (subject: ErasureSubject, tx: DbClient): Promise<number> => {
    if (subject.kind === 'lead') {
      return 0;
    }

    if (subject.kind === 'contact') {
      const deletedMessages = await tx
        .delete(portalMessages)
        .where(
          and(
            eq(portalMessages.clientId, subject.clientId),
            eq(portalMessages.contactId, subject.contactId),
          ),
        )
        .returning({ id: portalMessages.id });

      const deletedSessions = await tx
        .delete(portalSessions)
        .where(
          and(
            eq(portalSessions.clientId, subject.clientId),
            eq(portalSessions.contactId, subject.contactId),
          ),
        )
        .returning({ id: portalSessions.id });

      const deletedMagicLinks = await tx
        .delete(portalMagicLinkTokens)
        .where(
          and(
            eq(portalMagicLinkTokens.clientId, subject.clientId),
            eq(portalMagicLinkTokens.contactId, subject.contactId),
          ),
        )
        .returning({ id: portalMagicLinkTokens.id });

      const deletedUnsubscribes = await tx
        .delete(unsubscribeTokens)
        .where(
          and(
            eq(unsubscribeTokens.clientId, subject.clientId),
            eq(unsubscribeTokens.contactId, subject.contactId),
          ),
        )
        .returning({ id: unsubscribeTokens.id });

      return (
        deletedMessages.length +
        deletedSessions.length +
        deletedMagicLinks.length +
        deletedUnsubscribes.length
      );
    }

    const deletedMessages = await tx
      .delete(portalMessages)
      .where(eq(portalMessages.clientId, subject.clientId))
      .returning({ id: portalMessages.id });

    const deletedSessions = await tx
      .delete(portalSessions)
      .where(eq(portalSessions.clientId, subject.clientId))
      .returning({ id: portalSessions.id });

    const deletedMagicLinks = await tx
      .delete(portalMagicLinkTokens)
      .where(eq(portalMagicLinkTokens.clientId, subject.clientId))
      .returning({ id: portalMagicLinkTokens.id });

    const deletedLinks = await tx
      .delete(portalLinks)
      .where(eq(portalLinks.clientId, subject.clientId))
      .returning({ id: portalLinks.id });

    const deletedUnsubscribes = await tx
      .delete(unsubscribeTokens)
      .where(eq(unsubscribeTokens.clientId, subject.clientId))
      .returning({ id: unsubscribeTokens.id });

    return (
      deletedMessages.length +
      deletedSessions.length +
      deletedMagicLinks.length +
      deletedLinks.length +
      deletedUnsubscribes.length
    );
  },
};

/**
 * Retention sweep activity provider for client portal engagement (TASK-0108 / ADR-0022 §9).
 * Treats `portal_links.last_accessed_at >= since` or client-authored
 * `portal_messages.created_at >= since` as active client engagement.
 */
export const portalActivityProvider: ActivityProvider = {
  id: 'portal',

  activeClientIds: async (
    tx: DbClient,
    since: Date,
    candidateIds: readonly string[],
  ): Promise<string[]> => {
    if (candidateIds.length === 0) {
      return [];
    }

    const activeIds = new Set<string>();
    const candidateList = [...candidateIds];

    const accessedLinkRows = await tx
      .selectDistinct({ clientId: portalLinks.clientId })
      .from(portalLinks)
      .where(
        and(inArray(portalLinks.clientId, candidateList), gte(portalLinks.lastAccessedAt, since)),
      );

    for (const row of accessedLinkRows) {
      activeIds.add(row.clientId);
    }

    const clientMessageRows = await tx
      .selectDistinct({ clientId: portalMessages.clientId })
      .from(portalMessages)
      .where(
        and(
          inArray(portalMessages.clientId, candidateList),
          eq(portalMessages.authorRole, 'client'),
          gte(portalMessages.createdAt, since),
        ),
      );

    for (const row of clientMessageRows) {
      activeIds.add(row.clientId);
    }

    return [...activeIds];
  },
};
