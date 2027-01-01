import { type PGlite } from '@electric-sql/pglite';
import { E2E_PROJECT_DELIVERED_ID } from './e2e-projects-helper';

export const E2E_PORTAL_MSG_UNREAD_1_ID = '01920000-0000-7000-8000-000000000951';
export const E2E_PORTAL_MSG_UNREAD_2_ID = '01920000-0000-7000-8000-000000000952';

export const E2E_TIMELINE_PORTAL_ACCESS_ID = '01920000-0000-7000-8000-000000000961';
export const E2E_TIMELINE_PORTAL_REVOKED_ID = '01920000-0000-7000-8000-000000000962';
export const E2E_TIMELINE_PORTAL_MSG_RECV_ID = '01920000-0000-7000-8000-000000000963';
export const E2E_TIMELINE_PORTAL_MSG_SENT_ID = '01920000-0000-7000-8000-000000000964';

/**
 * Seeds unread client-authored `portal_messages` (including plain-text `<script>` payload)
 * and all 4 E9 `client_timeline_events` on `E2E_PROJECT_DELIVERED_ID` for TASK-0112 E2E tests.
 */
export async function seedAllE2ePortalData(pglite: PGlite): Promise<void> {
  const now = new Date().toISOString();

  const projectRes = await pglite.query<{ client_id: string }>(
    `SELECT client_id FROM projects WHERE id = $1 LIMIT 1`,
    [E2E_PROJECT_DELIVERED_ID],
  );
  const clientId = projectRes.rows[0]?.client_id;
  if (!clientId) {
    throw new Error('Could not resolve client_id for E2E_PROJECT_DELIVERED_ID');
  }

  const contactRes = await pglite.query<{ id: string }>(
    `SELECT id FROM client_contacts WHERE client_id = $1 ORDER BY is_primary DESC, created_at ASC LIMIT 1`,
    [clientId],
  );
  const primaryContactId = contactRes.rows[0]?.id ?? null;

  const portalMessagesToSeed = [
    {
      id: E2E_PORTAL_MSG_UNREAD_1_ID,
      body: 'Hi! Can we confirm the wardrobe moodboard before Tuesday?',
      createdAt: '2026-06-10T09:00:00Z',
    },
    {
      id: E2E_PORTAL_MSG_UNREAD_2_ID,
      body: 'Also checking if <script>alert(1)</script> shows safely as plain text.',
      createdAt: '2026-06-10T09:05:00Z',
    },
  ];

  for (const msg of portalMessagesToSeed) {
    await pglite.query(
      `INSERT INTO portal_messages (
        id, project_id, client_id, author_role, contact_id, body,
        read_by_owner_at, read_by_client_at, sender_ip_anonymized, created_at
      ) VALUES (
        $1, $2, $3, 'client', $4, $5,
        NULL, $6, '192.0.2.0', $6
      ) ON CONFLICT (id) DO NOTHING`,
      [msg.id, E2E_PROJECT_DELIVERED_ID, clientId, primaryContactId, msg.body, msg.createdAt],
    );
  }

  const syntheticLinkId = '01920000-0000-7000-8000-000000000970';
  const portalEvents = [
    {
      id: E2E_TIMELINE_PORTAL_ACCESS_ID,
      type: 'portal.access_sent',
      occurredAt: '2026-06-10T08:00:00Z',
      actorType: 'owner',
      subjectType: 'portal_link',
      subjectId: syntheticLinkId,
      data: JSON.stringify({ portal_link_id: syntheticLinkId }),
    },
    {
      id: E2E_TIMELINE_PORTAL_REVOKED_ID,
      type: 'portal.link_revoked',
      occurredAt: '2026-06-10T08:30:00Z',
      actorType: 'owner',
      subjectType: 'portal_link',
      subjectId: syntheticLinkId,
      data: JSON.stringify({ portal_link_id: syntheticLinkId }),
    },
    {
      id: E2E_TIMELINE_PORTAL_MSG_RECV_ID,
      type: 'portal.message_received',
      occurredAt: '2026-06-10T09:00:00Z',
      actorType: 'client',
      subjectType: 'portal_message',
      subjectId: E2E_PORTAL_MSG_UNREAD_1_ID,
      data: JSON.stringify({
        portal_message_id: E2E_PORTAL_MSG_UNREAD_1_ID,
        project_id: E2E_PROJECT_DELIVERED_ID,
      }),
    },
    {
      id: E2E_TIMELINE_PORTAL_MSG_SENT_ID,
      type: 'portal.message_sent',
      occurredAt: '2026-06-10T09:10:00Z',
      actorType: 'owner',
      subjectType: 'portal_message',
      subjectId: E2E_PORTAL_MSG_UNREAD_2_ID,
      data: JSON.stringify({
        portal_message_id: E2E_PORTAL_MSG_UNREAD_2_ID,
        project_id: E2E_PROJECT_DELIVERED_ID,
      }),
    },
  ];

  for (const evt of portalEvents) {
    await pglite.query(
      `INSERT INTO client_timeline_events (
        id, client_id, type, occurred_at, actor_type, actor_id, subject_type, subject_id, data, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, NULL, $6, $7, $8::jsonb, $9
      ) ON CONFLICT (id) DO NOTHING`,
      [
        evt.id,
        clientId,
        evt.type,
        evt.occurredAt,
        evt.actorType,
        evt.subjectType,
        evt.subjectId,
        evt.data,
        now,
      ],
    );
  }
}
