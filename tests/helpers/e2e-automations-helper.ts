import { type PGlite } from '@electric-sql/pglite';
import { E2E_PROJECT_INQUIRY_2_ID } from './e2e-projects-helper';

export const E2E_RUN_SUCCEEDED_ID = '01920000-0000-7000-8000-000000000801';
export const E2E_RUN_SKIPPED_ID = '01920000-0000-7000-8000-000000000802';
export const E2E_RUN_FAILED_ID = '01920000-0000-7000-8000-000000000803';
export const E2E_SHOOT_PORTRAIT_ID = '01920000-0000-7000-8000-000000000809';

export const E2E_EMAIL_MSG_SENT_ID = '01920000-0000-7000-8000-000000000811';
export const E2E_EMAIL_MSG_SUPPRESSED_ID = '01920000-0000-7000-8000-000000000812';

export const E2E_TIMELINE_SHOOT_ID = '01920000-0000-7000-8000-000000000821';
export const E2E_TIMELINE_APPT_SCHED_ID = '01920000-0000-7000-8000-000000000822';
export const E2E_TIMELINE_APPT_CANCEL_ID = '01920000-0000-7000-8000-000000000823';
export const E2E_TIMELINE_EMAIL_SENT_ID = '01920000-0000-7000-8000-000000000824';
export const E2E_TIMELINE_AUTO_EXEC_ID = '01920000-0000-7000-8000-000000000825';
export const E2E_TIMELINE_AUTO_FAIL_ID = '01920000-0000-7000-8000-000000000826';

/**
 * Seeds terminal/failed `automation_runs`, metadata-only `email_messages`, and
 * E3/E4/E8 `client_timeline_events` for `TASK-0104` E2E tests while preserving
 * `0 pending` (`scheduled`/`held`) counts on all starter rules for `TASK-0103`.
 */
export async function seedAllE2eAutomationLogsAndTimeline(pglite: PGlite): Promise<void> {
  const now = new Date().toISOString();

  const projectRes = await pglite.query<{ client_id: string }>(
    `SELECT client_id FROM projects WHERE id = $1 LIMIT 1`,
    [E2E_PROJECT_INQUIRY_2_ID],
  );
  const clientId = projectRes.rows[0]?.client_id;
  if (!clientId) {
    throw new Error('Could not resolve client_id for E2E_PROJECT_INQUIRY_2_ID');
  }

  const contactRes = await pglite.query<{ id: string }>(
    `SELECT id FROM client_contacts WHERE client_id = $1 ORDER BY is_primary DESC, created_at ASC LIMIT 1`,
    [clientId],
  );
  const primaryContactId = contactRes.rows[0]?.id ?? null;

  const starterAutomationId = '01920000-0000-7000-8000-000000000701';
  const chainId = '01920000-0000-7000-8000-000000000899';

  await pglite.query(
    `INSERT INTO shoots (
      id, project_id, title, starts_at, ends_at, timezone, created_at, updated_at
    ) VALUES ($1, $2, 'Lucas Portrait Shoot', '2027-07-10T14:00:00.000Z', '2027-07-10T16:00:00.000Z', 'Europe/Berlin', $3, $4)
    ON CONFLICT (id) DO NOTHING`,
    [E2E_SHOOT_PORTRAIT_ID, E2E_PROJECT_INQUIRY_2_ID, now, now],
  );

  const runsToSeed = [
    {
      id: E2E_RUN_SUCCEEDED_ID,
      dedupeKey: 'e2e-run-succeeded-1',
      status: 'succeeded',
      scheduledFor: '2026-06-01T09:00:00Z',
      actionsResult: JSON.stringify([{ index: 0, type: 'send_email', status: 'succeeded' }]),
      skipReason: null,
      errorCode: null,
      attempts: 1,
      executedAt: '2026-06-01T09:00:05Z',
    },
    {
      id: E2E_RUN_SKIPPED_ID,
      dedupeKey: 'e2e-run-skipped-1',
      status: 'skipped',
      scheduledFor: '2026-06-02T09:00:00Z',
      actionsResult: '[]',
      skipReason: 'missing_marketing_consent',
      errorCode: null,
      attempts: 1,
      executedAt: '2026-06-02T09:00:05Z',
    },
    {
      id: E2E_RUN_FAILED_ID,
      dedupeKey: 'e2e-run-failed-1',
      status: 'failed',
      scheduledFor: '2026-06-03T09:00:00Z',
      actionsResult: '[]',
      skipReason: null,
      errorCode: 'SmtpConnectionError',
      attempts: 5,
      executedAt: '2026-06-03T09:05:00Z',
    },
  ];

  for (const run of runsToSeed) {
    await pglite.query(
      `INSERT INTO automation_runs (
        id, automation_id, automation_name_snapshot, project_id, client_id, shoot_id,
        trigger_type, dedupe_key, status, scheduled_for, chain_id, chain_depth,
        visited_automation_ids, actions_result, skip_reason, error_code, attempts, executed_at, created_at, updated_at
      ) VALUES (
        $1, $2, 'Booking confirmation', $3, $4, NULL,
        'stage_changed', $5, $6, $7, $8, 0,
        '[]'::jsonb, $9::jsonb, $10, $11, $12, $13, $14, $15
      ) ON CONFLICT (id) DO NOTHING`,
      [
        run.id,
        starterAutomationId,
        E2E_PROJECT_INQUIRY_2_ID,
        clientId,
        run.dedupeKey,
        run.status,
        run.scheduledFor,
        chainId,
        run.actionsResult,
        run.skipReason,
        run.errorCode,
        run.attempts,
        run.executedAt,
        now,
        now,
      ],
    );
  }

  const messagesToSeed = [
    {
      id: E2E_EMAIL_MSG_SENT_ID,
      templateId: '01920000-0000-7000-8000-000000000601',
      runId: E2E_RUN_SUCCEEDED_ID,
      category: 'transactional',
      locale: 'en',
      subjectPreview: 'Booking confirmed: Lucas Portrait Session — Photo Studio',
      status: 'sent',
      suppressionReason: null,
      sentAt: '2026-06-01T09:00:10Z',
    },
    {
      id: E2E_EMAIL_MSG_SUPPRESSED_ID,
      templateId: '01920000-0000-7000-8000-000000000606',
      runId: E2E_RUN_SKIPPED_ID,
      category: 'marketing',
      locale: 'de',
      subjectPreview: null,
      status: 'suppressed',
      suppressionReason: 'missing_marketing_consent',
      sentAt: null,
    },
  ];

  for (const msg of messagesToSeed) {
    await pglite.query(
      `INSERT INTO email_messages (
        id, client_id, contact_id, project_id, email_template_id, template_version,
        automation_run_id, recipient_role, category, locale, subject_preview, status,
        suppression_reason, error_class, sent_at, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, 1,
        $6, 'primary_contact', $7, $8, $9, $10,
        $11, NULL, $12, $13
      ) ON CONFLICT (id) DO NOTHING`,
      [
        msg.id,
        clientId,
        primaryContactId,
        E2E_PROJECT_INQUIRY_2_ID,
        msg.templateId,
        msg.runId,
        msg.category,
        msg.locale,
        msg.subjectPreview,
        msg.status,
        msg.suppressionReason,
        msg.sentAt,
        now,
      ],
    );
  }

  const timelineEventsToSeed = [
    {
      id: E2E_TIMELINE_SHOOT_ID,
      type: 'shoot.scheduled',
      occurredAt: '2026-06-01T10:00:00Z',
      actorType: 'owner',
      subjectType: 'shoot',
      subjectId: E2E_TIMELINE_SHOOT_ID,
      data: JSON.stringify({ project_id: E2E_PROJECT_INQUIRY_2_ID }),
    },
    {
      id: E2E_TIMELINE_APPT_SCHED_ID,
      type: 'appointment.scheduled',
      occurredAt: '2026-06-01T10:05:00Z',
      actorType: 'owner',
      subjectType: 'appointment',
      subjectId: E2E_TIMELINE_APPT_SCHED_ID,
      data: '{}',
    },
    {
      id: E2E_TIMELINE_APPT_CANCEL_ID,
      type: 'appointment.cancelled',
      occurredAt: '2026-06-01T10:10:00Z',
      actorType: 'owner',
      subjectType: 'appointment',
      subjectId: E2E_TIMELINE_APPT_CANCEL_ID,
      data: '{}',
    },
    {
      id: E2E_TIMELINE_EMAIL_SENT_ID,
      type: 'email.sent',
      occurredAt: '2026-06-01T10:15:00Z',
      actorType: 'system',
      subjectType: 'email_message',
      subjectId: E2E_EMAIL_MSG_SENT_ID,
      data: JSON.stringify({ category: 'transactional' }),
    },
    {
      id: E2E_TIMELINE_AUTO_EXEC_ID,
      type: 'automation.executed',
      occurredAt: '2026-06-01T10:20:00Z',
      actorType: 'system',
      subjectType: 'automation_run',
      subjectId: E2E_RUN_SUCCEEDED_ID,
      data: JSON.stringify({ trigger_type: 'stage_changed' }),
    },
    {
      id: E2E_TIMELINE_AUTO_FAIL_ID,
      type: 'automation.failed',
      occurredAt: '2026-06-01T10:25:00Z',
      actorType: 'system',
      subjectType: 'automation_run',
      subjectId: E2E_RUN_FAILED_ID,
      data: JSON.stringify({ trigger_type: 'stage_changed' }),
    },
  ];

  for (const evt of timelineEventsToSeed) {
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
