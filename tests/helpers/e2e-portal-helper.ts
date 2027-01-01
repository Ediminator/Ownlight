import { createHash } from 'node:crypto';
import { type PGlite } from '@electric-sql/pglite';
import {
  E2E_PROJECT_BOOKED_ID,
  E2E_PROJECT_DELIVERED_ID,
  E2E_PROJECT_EDITING_ID,
  E2E_PROJECT_SHOT_ID,
} from './e2e-projects-helper';

export const E2E_PORTAL_MSG_UNREAD_1_ID = '01920000-0000-7000-8000-000000000951';
export const E2E_PORTAL_MSG_UNREAD_2_ID = '01920000-0000-7000-8000-000000000952';

export const E2E_TIMELINE_PORTAL_ACCESS_ID = '01920000-0000-7000-8000-000000000961';
export const E2E_TIMELINE_PORTAL_REVOKED_ID = '01920000-0000-7000-8000-000000000962';
export const E2E_TIMELINE_PORTAL_MSG_RECV_ID = '01920000-0000-7000-8000-000000000963';
export const E2E_TIMELINE_PORTAL_MSG_SENT_ID = '01920000-0000-7000-8000-000000000964';

export const E2E_SHOT_PORTAL_LINK_ID = '01920000-0000-7000-8000-000000000971';
export const E2E_SHOT_PORTAL_TOKEN = 'e2e-shot-portal-token-0971';
export const E2E_SHOT_SHOOT_ID = '01920000-0000-7000-8000-000000000972';
export const E2E_VALID_MAGIC_LINK_ID = '01920000-0000-7000-8000-000000000973';
export const E2E_VALID_MAGIC_LINK_TOKEN = 'e2e-valid-magic-link-0973';
export const E2E_EXPIRED_MAGIC_LINK_ID = '01920000-0000-7000-8000-000000000974';
export const E2E_EXPIRED_MAGIC_LINK_TOKEN = 'e2e-expired-magic-link-0974';

export const E2E_EXPIRED_PORTAL_LINK_ID = '01920000-0000-7000-8000-000000000975';
export const E2E_EXPIRED_PORTAL_TOKEN = 'e2e-expired-portal-token-0975';

export const E2E_DOCUMENTS_MAGIC_LINK_ID = '01920000-0000-7000-8000-000000000981';
export const E2E_DOCUMENTS_MAGIC_LINK_TOKEN = 'e2e-documents-magic-link-0981';
export const E2E_UNSUBSCRIBE_EN_TOKEN_ID = '01920000-0000-7000-8000-000000000982';
export const E2E_UNSUBSCRIBE_EN_TOKEN = 'e2e-unsubscribe-en-token-0982';
export const E2E_UNSUBSCRIBE_DE_TOKEN_ID = '01920000-0000-7000-8000-000000000983';
export const E2E_UNSUBSCRIBE_DE_TOKEN = 'e2e-unsubscribe-de-token-0983';
export const E2E_UNSUBSCRIBE_EN_CONSENT_ID = '01920000-0000-7000-8000-000000000984';
export const E2E_UNSUBSCRIBE_DE_CONSENT_ID = '01920000-0000-7000-8000-000000000985';

export const E2E_JOURNEY_MAGIC_LINK_EN_ID = '01920000-0000-7000-8000-000000000991';
export const E2E_JOURNEY_MAGIC_LINK_EN_TOKEN = 'e2e-journey-magic-link-en-0991';
export const E2E_JOURNEY_MAGIC_LINK_DE_ID = '01920000-0000-7000-8000-000000000992';
export const E2E_JOURNEY_MAGIC_LINK_DE_TOKEN = 'e2e-journey-magic-link-de-0992';
export const E2E_JOURNEY_UNSUB_EN_TOKEN_ID = '01920000-0000-7000-8000-000000000993';
export const E2E_JOURNEY_UNSUB_EN_TOKEN = 'e2e-journey-unsub-en-token-0993';
export const E2E_JOURNEY_UNSUB_DE_TOKEN_ID = '01920000-0000-7000-8000-000000000994';
export const E2E_JOURNEY_UNSUB_DE_TOKEN = 'e2e-journey-unsub-de-token-0994';
export const E2E_JOURNEY_UNSUB_EN_CONSENT_ID = '01920000-0000-7000-8000-000000000995';
export const E2E_JOURNEY_UNSUB_DE_CONSENT_ID = '01920000-0000-7000-8000-000000000996';

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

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

  // Seed active & expired portal links + magic links + shoot for TASK-0113 E2E tests
  const shotProjRes = await pglite.query<{ client_id: string }>(
    `SELECT client_id FROM projects WHERE id = $1 LIMIT 1`,
    [E2E_PROJECT_SHOT_ID],
  );
  const shotClientId = shotProjRes.rows[0]?.client_id;
  if (!shotClientId) {
    throw new Error('Could not resolve client_id for E2E_PROJECT_SHOT_ID');
  }
  const shotContactRes = await pglite.query<{ id: string }>(
    `SELECT id FROM client_contacts WHERE client_id = $1 ORDER BY is_primary DESC, created_at ASC LIMIT 1`,
    [shotClientId],
  );
  const shotContactId = shotContactRes.rows[0]?.id;
  if (!shotContactId) {
    throw new Error('Could not resolve primary contact_id for E2E_PROJECT_SHOT_ID');
  }

  await pglite.query(
    `INSERT INTO portal_links (
      id, project_id, client_id, is_enabled, magic_link_enabled, token_hash, token_encrypted,
      expires_at, revoked_at, created_at, updated_at
    ) VALUES (
      $1, $2, $3, true, true, $4, NULL,
      '2099-01-01T00:00:00Z', NULL, $5, $5
    ) ON CONFLICT (id) DO NOTHING`,
    [
      E2E_SHOT_PORTAL_LINK_ID,
      E2E_PROJECT_SHOT_ID,
      shotClientId,
      sha256Hex(E2E_SHOT_PORTAL_TOKEN),
      now,
    ],
  );

  await pglite.query(
    `INSERT INTO shoots (
      id, project_id, title, starts_at, ends_at, timezone, created_at, updated_at
    ) VALUES (
      $1, $2, 'Golden Hour Engagement Session', '2027-05-15T14:00:00Z', '2027-05-15T16:30:00Z', 'Europe/Berlin', $3, $3
    ) ON CONFLICT (id) DO NOTHING`,
    [E2E_SHOT_SHOOT_ID, E2E_PROJECT_SHOT_ID, now],
  );

  await pglite.query(
    `INSERT INTO portal_magic_link_tokens (
      id, portal_link_id, client_id, contact_id, token_hash, token_encrypted,
      expires_at, consumed_at, request_ip_anonymized, created_at
    ) VALUES (
      $1, $2, $3, $4, $5, NULL,
      '2099-01-01T00:00:00Z', NULL, '192.0.2.0', $6
    ) ON CONFLICT (id) DO NOTHING`,
    [
      E2E_VALID_MAGIC_LINK_ID,
      E2E_SHOT_PORTAL_LINK_ID,
      shotClientId,
      shotContactId,
      sha256Hex(E2E_VALID_MAGIC_LINK_TOKEN),
      now,
    ],
  );

  await pglite.query(
    `INSERT INTO portal_magic_link_tokens (
      id, portal_link_id, client_id, contact_id, token_hash, token_encrypted,
      expires_at, consumed_at, request_ip_anonymized, created_at
    ) VALUES (
      $1, $2, $3, $4, $5, NULL,
      '2020-01-01T00:00:00Z', NULL, '192.0.2.0', $6
    ) ON CONFLICT (id) DO NOTHING`,
    [
      E2E_EXPIRED_MAGIC_LINK_ID,
      E2E_SHOT_PORTAL_LINK_ID,
      shotClientId,
      shotContactId,
      sha256Hex(E2E_EXPIRED_MAGIC_LINK_TOKEN),
      now,
    ],
  );

  await pglite.query(
    `INSERT INTO portal_magic_link_tokens (
      id, portal_link_id, client_id, contact_id, token_hash, token_encrypted,
      expires_at, consumed_at, request_ip_anonymized, created_at
    ) VALUES (
      $1, $2, $3, $4, $5, NULL,
      '2099-01-01T00:00:00Z', NULL, '192.0.2.0', $6
    ) ON CONFLICT (id) DO NOTHING`,
    [
      E2E_DOCUMENTS_MAGIC_LINK_ID,
      E2E_SHOT_PORTAL_LINK_ID,
      shotClientId,
      shotContactId,
      sha256Hex(E2E_DOCUMENTS_MAGIC_LINK_TOKEN),
      now,
    ],
  );

  // Seed cookieless unsubscribe tokens + granted marketing consent for TASK-0114 /u/[token] E2E
  await pglite.query(
    `INSERT INTO unsubscribe_tokens (
      id, contact_id, client_id, token_hash, token_encrypted, created_at
    ) VALUES (
      $1, $2, $3, $4, NULL, $5
    ) ON CONFLICT (contact_id) DO NOTHING`,
    [
      E2E_UNSUBSCRIBE_EN_TOKEN_ID,
      shotContactId,
      shotClientId,
      sha256Hex(E2E_UNSUBSCRIBE_EN_TOKEN),
      now,
    ],
  );
  await pglite.query(
    `INSERT INTO consent_records (
      id, contact_id, purpose, status, effective_on, method, recorded_by_actor_type, created_at
    ) VALUES (
      $1, $2, 'marketing', 'granted', '2026-01-01', 'email', 'owner', $3
    ) ON CONFLICT (id) DO NOTHING`,
    [E2E_UNSUBSCRIBE_EN_CONSENT_ID, shotContactId, now],
  );

  if (primaryContactId && primaryContactId !== shotContactId) {
    await pglite.query(
      `INSERT INTO unsubscribe_tokens (
        id, contact_id, client_id, token_hash, token_encrypted, created_at
      ) VALUES (
        $1, $2, $3, $4, NULL, $5
      ) ON CONFLICT (contact_id) DO NOTHING`,
      [
        E2E_UNSUBSCRIBE_DE_TOKEN_ID,
        primaryContactId,
        clientId,
        sha256Hex(E2E_UNSUBSCRIBE_DE_TOKEN),
        now,
      ],
    );
    await pglite.query(
      `INSERT INTO consent_records (
        id, contact_id, purpose, status, effective_on, method, recorded_by_actor_type, created_at
      ) VALUES (
        $1, $2, 'marketing', 'granted', '2026-01-01', 'email', 'owner', $3
      ) ON CONFLICT (id) DO NOTHING`,
      [E2E_UNSUBSCRIBE_DE_CONSENT_ID, primaryContactId, now],
    );
  }

  const editingProjRes = await pglite.query<{ client_id: string }>(
    `SELECT client_id FROM projects WHERE id = $1 LIMIT 1`,
    [E2E_PROJECT_EDITING_ID],
  );
  const editingClientId = editingProjRes.rows[0]?.client_id;
  if (editingClientId) {
    await pglite.query(
      `INSERT INTO portal_links (
        id, project_id, client_id, is_enabled, magic_link_enabled, token_hash, token_encrypted,
        expires_at, revoked_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, true, true, $4, NULL,
        '2020-01-01T00:00:00Z', NULL, $5, $5
      ) ON CONFLICT (id) DO NOTHING`,
      [
        E2E_EXPIRED_PORTAL_LINK_ID,
        E2E_PROJECT_EDITING_ID,
        editingClientId,
        sha256Hex(E2E_EXPIRED_PORTAL_TOKEN),
        now,
      ],
    );
  }

  // Seed isolated EN & DE magic-link tokens and unsubscribe tokens for TASK-0115 Epic E9 Journey
  for (const magic of [
    { id: E2E_JOURNEY_MAGIC_LINK_EN_ID, token: E2E_JOURNEY_MAGIC_LINK_EN_TOKEN },
    { id: E2E_JOURNEY_MAGIC_LINK_DE_ID, token: E2E_JOURNEY_MAGIC_LINK_DE_TOKEN },
  ]) {
    await pglite.query(
      `INSERT INTO portal_magic_link_tokens (
        id, portal_link_id, client_id, contact_id, token_hash, token_encrypted,
        expires_at, consumed_at, request_ip_anonymized, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, NULL,
        '2099-01-01T00:00:00Z', NULL, '192.0.2.0', $6
      ) ON CONFLICT (id) DO NOTHING`,
      [magic.id, E2E_SHOT_PORTAL_LINK_ID, shotClientId, shotContactId, sha256Hex(magic.token), now],
    );
  }

  const bookedProjRes = await pglite.query<{ client_id: string }>(
    `SELECT client_id FROM projects WHERE id = $1 LIMIT 1`,
    [E2E_PROJECT_BOOKED_ID],
  );
  const bookedClientId = bookedProjRes.rows[0]?.client_id;
  if (bookedClientId) {
    const bookedContactRes = await pglite.query<{ id: string }>(
      `SELECT id FROM client_contacts WHERE client_id = $1 ORDER BY is_primary DESC, created_at ASC LIMIT 1`,
      [bookedClientId],
    );
    const bookedContactId = bookedContactRes.rows[0]?.id;
    if (bookedContactId) {
      await pglite.query(
        `INSERT INTO unsubscribe_tokens (
          id, contact_id, client_id, token_hash, token_encrypted, created_at
        ) VALUES (
          $1, $2, $3, $4, NULL, $5
        ) ON CONFLICT (contact_id) DO NOTHING`,
        [
          E2E_JOURNEY_UNSUB_EN_TOKEN_ID,
          bookedContactId,
          bookedClientId,
          sha256Hex(E2E_JOURNEY_UNSUB_EN_TOKEN),
          now,
        ],
      );
      await pglite.query(
        `INSERT INTO consent_records (
          id, contact_id, purpose, status, effective_on, method, recorded_by_actor_type, created_at
        ) VALUES (
          $1, $2, 'marketing', 'granted', '2026-01-01', 'email', 'owner', $3
        ) ON CONFLICT (id) DO NOTHING`,
        [E2E_JOURNEY_UNSUB_EN_CONSENT_ID, bookedContactId, now],
      );
    }
  }

  const extraClientRes = await pglite.query<{ id: string }>(
    `SELECT id FROM clients ORDER BY created_at ASC OFFSET 20 LIMIT 1`,
  );
  const extraClientId = extraClientRes.rows[0]?.id;
  if (extraClientId) {
    const extraContactRes = await pglite.query<{ id: string }>(
      `SELECT id FROM client_contacts WHERE client_id = $1 ORDER BY is_primary DESC, created_at ASC LIMIT 1`,
      [extraClientId],
    );
    const extraContactId = extraContactRes.rows[0]?.id;
    if (extraContactId) {
      await pglite.query(
        `INSERT INTO unsubscribe_tokens (
          id, contact_id, client_id, token_hash, token_encrypted, created_at
        ) VALUES (
          $1, $2, $3, $4, NULL, $5
        ) ON CONFLICT (contact_id) DO NOTHING`,
        [
          E2E_JOURNEY_UNSUB_DE_TOKEN_ID,
          extraContactId,
          extraClientId,
          sha256Hex(E2E_JOURNEY_UNSUB_DE_TOKEN),
          now,
        ],
      );
      await pglite.query(
        `INSERT INTO consent_records (
          id, contact_id, purpose, status, effective_on, method, recorded_by_actor_type, created_at
        ) VALUES (
          $1, $2, 'marketing', 'granted', '2026-01-01', 'email', 'owner', $3
        ) ON CONFLICT (id) DO NOTHING`,
        [E2E_JOURNEY_UNSUB_DE_CONSENT_ID, extraContactId, now],
      );
    }
  }
}
