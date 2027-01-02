import { logger } from '@/server/log';
import { type ActorType, AuditMetadataValidationError } from './types';

/**
 * Standard agent and token attribution metadata fields (TASK-0007).
 */
export const AGENT_ATTRIBUTION_KEYS = [
  'token_id',
  'tool_name',
  'command_name',
  'args_hash',
] as const;

export const CLIENT_AUDIT_KEYS = [
  'changed_fields',
  'contact_id',
  'address_type',
  'duplicate_acknowledged',
] as const;

export const ACTION_METADATA_ALLOWLIST = new Map<string, readonly string[]>([
  ['auth.setup.completed', ['owner_id', 'setup_method', 'ip_anonymized']],
  ['auth.sign_in.success', ['session_id', 'auth_method', 'ip_anonymized']],
  ['auth.sign_in.failure', ['failure_reason', 'ip_anonymized']],
  ['auth.sign_out.success', ['session_id', 'everywhere']],
  ['auth.password_reset.requested', ['rate_limit_bucket', 'ip_anonymized']],
  ['auth.password_reset.completed', ['duration_ms']],
  ['auth.mfa.totp_enabled', ['user_id', 'ip_anonymized']],
  ['auth.mfa.totp_disabled', ['user_id', 'ip_anonymized']],
  ['auth.mfa.recovery_code_used', ['user_id', 'code_id', 'ip_anonymized']],
  ['auth.mfa.recovery_codes_regenerated', ['user_id', 'count', 'ip_anonymized']],
  ['auth.mfa.passkey_registered', ['user_id', 'passkey_id', 'passkey_name', 'ip_anonymized']],
  ['auth.mfa.passkey_deleted', ['user_id', 'passkey_id', 'ip_anonymized']],
  ['auth.mfa.postponed', ['user_id', 'postponed_until', 'ip_anonymized']],
  [
    'retention.sweep.completed',
    [
      'policy_id',
      'scanned_count',
      'deleted_count',
      'held_count',
      'failed_count',
      'dry_run',
      'duration_ms',
      'policies',
    ],
  ],
  ['agent.tool.invoked', [...AGENT_ATTRIBUTION_KEYS, 'status', 'duration_ms']],
  ['agent.command.executed', [...AGENT_ATTRIBUTION_KEYS, 'exit_code', 'duration_ms']],
  ['client.created', CLIENT_AUDIT_KEYS],
  ['client.updated', CLIENT_AUDIT_KEYS],
  ['client.contact.added', CLIENT_AUDIT_KEYS],
  ['client.contact.updated', CLIENT_AUDIT_KEYS],
  ['client.contact.removed', CLIENT_AUDIT_KEYS],
  ['client.address.upserted', CLIENT_AUDIT_KEYS],
  ['client.address.removed', CLIENT_AUDIT_KEYS],
  ['client.tags.changed', ['tag_count', 'created_tag_count']],
  ['client.note.created', ['note_id']],
  ['client.note.updated', ['note_id']],
  ['client.note.deleted', ['note_id']],
  ['consent.granted', ['contact_id', 'purpose', 'method']],
  ['consent.withdrawn', ['contact_id', 'purpose', 'method']],
  ['client.legal_hold.set', ['reason', 'until']],
  ['client.legal_hold.updated', ['reason', 'until']],
  ['client.legal_hold.released', ['reason']],
  [
    'privacy.export.generated',
    ['contact_id', 'lead_id', 'subject_kind', 'format', 'locale', 'category_count'],
  ],
  ['privacy.erasure.completed', ['subject_kind', 'category_counts']],
  ['privacy.erasure.blocked', ['subject_kind', 'hold_count']],
  ['integration.google.connected', ['provider', 'scope', 'scopes', 'user_id', 'ip_anonymized']],
  [
    'integration.google.disconnected',
    ['provider', 'delete_synced_contacts', 'remote_revoked', 'user_id', 'ip_anonymized'],
  ],
  [
    'integration.google.contacts_synced',
    ['batchSize', 'syncedCount', 'failedCount', 'batch_size', 'synced_count', 'failed_count'],
  ],
  ['inquiry_form.created', ['form_id', 'changed_fields']],
  ['inquiry_form.updated', ['form_id', 'changed_fields']],
  ['inquiry_form.published', ['form_id', 'changed_fields']],
  ['inquiry_form.unpublished', ['form_id', 'changed_fields']],
  ['inquiry_form.archived', ['form_id', 'changed_fields']],
  ['inquiry_form.notice_versioned', ['form_id', 'version']],
  ['lead.received', ['form_id', 'verification', 'delivery_mode']],
  ['lead.status_changed', ['from', 'to']],
  ['lead.deleted', ['count', 'bulk']],
  ['lead.auto_reply.sent', ['reason']],
  ['lead.auto_reply.suppressed', ['reason']],
  ['lead.auto_reply.failed', ['reason']],
  ['lead.converted', ['client_id', 'mode']],
  ['project.created', ['project_id', 'client_id', 'project_type', 'stage_id', 'lead_id']],
  ['project.updated', ['project_id', 'changed_fields']],
  [
    'project.stage_changed',
    ['project_id', 'from_stage_id', 'to_stage_id', 'from_stage', 'to_stage'],
  ],
  ['project.deleted', ['project_id', 'client_id']],
  ['shoot.created', ['shoot_id', 'project_id', 'starts_at']],
  ['shoot.updated', ['shoot_id', 'project_id', 'changed_fields']],
  ['shoot.deleted', ['shoot_id', 'project_id']],
  ['stage_config.updated', ['stage_count', 'changed_stages']],
  ['booking_type.created', ['booking_type_id', 'slug', 'duration_minutes']],
  ['booking_type.updated', ['booking_type_id', 'changed_fields']],
  ['booking_type.deleted', ['booking_type_id']],
  [
    'appointment.created',
    ['appointment_id', 'booking_type_id', 'starts_at', 'location_type', 'client_id', 'lead_id'],
  ],
  ['appointment.updated', ['appointment_id', 'changed_fields']],
  ['appointment.cancelled', ['appointment_id', 'reason']],
  ['blocked_time.created', ['blocked_time_id', 'starts_at', 'ends_at', 'all_day']],
  ['blocked_time.updated', ['blocked_time_id', 'changed_fields']],
  ['blocked_time.deleted', ['blocked_time_id']],
  ['availability.updated', ['schedule_count', 'override_count']],
  ['calendar_feed.created', ['feed_id', 'summary_level']],
  ['calendar_feed.revoked', ['feed_id']],
  ['integration.caldav.connected', ['account_id', 'server_url', 'calendar_name']],
  ['integration.caldav.disconnected', ['account_id']],
  ['calendar_sync.executed', ['provider', 'synced_count', 'failed_count', 'duration_ms']],
  [
    'package.created',
    [
      'package_id',
      'slug',
      'name',
      'base_price_minor',
      'currency',
      'tax_rate_basis_points',
      'is_active',
      'item_count',
      'changed_fields',
    ],
  ],
  [
    'package.updated',
    [
      'package_id',
      'slug',
      'name',
      'base_price_minor',
      'currency',
      'tax_rate_basis_points',
      'is_active',
      'item_count',
      'changed_fields',
    ],
  ],
  ['package.deleted', ['package_id', 'slug']],
  [
    'catalogue_item.created',
    [
      'catalogue_item_id',
      'slug',
      'name',
      'category',
      'unit_price_minor',
      'currency',
      'tax_rate_basis_points',
      'is_active',
      'changed_fields',
    ],
  ],
  [
    'catalogue_item.updated',
    [
      'catalogue_item_id',
      'slug',
      'name',
      'category',
      'unit_price_minor',
      'currency',
      'tax_rate_basis_points',
      'is_active',
      'changed_fields',
    ],
  ],
  ['catalogue_item.deleted', ['catalogue_item_id', 'slug']],
  [
    'studio_settings.tax_updated',
    [
      'changed_fields',
      'is_kleinunternehmer',
      'prices_include_tax',
      'default_tax_rate_basis_points',
      'tax_number',
      'vat_id',
    ],
  ],
  [
    'proposal.created',
    [
      'proposal_id',
      'project_id',
      'client_id',
      'title',
      'total_minor',
      'currency',
      'version',
      'status',
    ],
  ],
  [
    'proposal.updated',
    [
      'proposal_id',
      'project_id',
      'client_id',
      'title',
      'total_minor',
      'currency',
      'version',
      'status',
      'changed_fields',
    ],
  ],
  [
    'proposal.sent',
    ['proposal_id', 'project_id', 'client_id', 'total_minor', 'currency', 'valid_until'],
  ],
  ['proposal.accepted', ['proposal_id', 'project_id', 'client_id', 'total_minor', 'currency']],
  [
    'proposal.declined',
    ['proposal_id', 'project_id', 'client_id', 'total_minor', 'currency', 'has_decline_reason'],
  ],
  ['proposal.revoked', ['proposal_id', 'project_id', 'client_id', 'reason']],
  ['contract_template.created', ['template_id', 'slug', 'name', 'project_type_key', 'is_default']],
  ['contract_template.updated', ['template_id', 'slug', 'name', 'changed_fields']],
  ['contract_template.deleted', ['template_id', 'slug']],
  [
    'contract.created',
    [
      'contract_id',
      'project_id',
      'client_id',
      'contract_number',
      'title',
      'locale',
      'status',
      'template_id',
    ],
  ],
  [
    'contract.updated',
    [
      'contract_id',
      'project_id',
      'client_id',
      'contract_number',
      'title',
      'status',
      'changed_fields',
    ],
  ],
  ['contract.sent', ['contract_id', 'project_id', 'client_id', 'contract_number', 'valid_until']],
  [
    'contract.signed_by_client',
    ['contract_id', 'project_id', 'client_id', 'contract_number', 'signature_type'],
  ],
  ['contract.countersigned', ['contract_id', 'project_id', 'client_id', 'contract_number']],
  ['contract.voided', ['contract_id', 'project_id', 'client_id', 'contract_number', 'reason']],
  ['contract.revoked', ['contract_id', 'project_id', 'client_id', 'contract_number', 'reason']],
  [
    'contract.reminded',
    ['contract_id', 'project_id', 'client_id', 'contract_number', 'reminder_count'],
  ],
  [
    'studio_settings.contract_updated',
    ['changed_fields', 'contract_countersignature_mode', 'studio_country_code'],
  ],
  [
    'questionnaire_template.created',
    ['template_id', 'slug', 'project_type_key', 'version', 'is_active'],
  ],
  [
    'questionnaire_template.updated',
    ['template_id', 'slug', 'version', 'is_active', 'changed_fields'],
  ],
  ['questionnaire_template.deleted', ['template_id', 'slug']],
  [
    'questionnaire.created',
    [
      'questionnaire_id',
      'project_id',
      'client_id',
      'template_id',
      'template_version',
      'locale',
      'status',
    ],
  ],
  [
    'questionnaire.updated',
    ['questionnaire_id', 'project_id', 'client_id', 'locale', 'status', 'changed_fields'],
  ],
  [
    'questionnaire.sent',
    ['questionnaire_id', 'project_id', 'client_id', 'locale', 'due_at', 'valid_until'],
  ],
  ['questionnaire.reminded', ['questionnaire_id', 'project_id', 'client_id', 'reminder_count']],
  ['questionnaire.revoked', ['questionnaire_id', 'project_id', 'client_id', 'reason']],
  [
    'questionnaire.autosaved',
    ['questionnaire_id', 'project_id', 'client_id', 'draft_revision', 'answered_field_count'],
  ],
  [
    'questionnaire.submitted',
    ['questionnaire_id', 'project_id', 'client_id', 'submission_count', 'answered_field_count'],
  ],
  ['questionnaire.reopened', ['questionnaire_id', 'project_id', 'client_id', 'status']],
  [
    'questionnaire.timeline_synced',
    ['questionnaire_id', 'project_id', 'client_id', 'shoot_id', 'synced_item_count', 'sync_mode'],
  ],
  ['questionnaire.archived', ['questionnaire_id', 'project_id', 'client_id', 'token_revoked']],
  [
    'questionnaire.file_uploaded',
    [
      'questionnaire_id',
      'project_id',
      'client_id',
      'file_id',
      'field_id',
      'mime_type',
      'byte_size',
      'exif_stripped',
    ],
  ],
  [
    'questionnaire.file_deleted',
    ['questionnaire_id', 'project_id', 'client_id', 'file_id', 'field_id'],
  ],
  ['smtp_settings.updated', ['host', 'port', 'security_mode', 'is_enabled']],
  ['smtp_settings.cleared', ['host', 'port', 'security_mode', 'is_enabled']],
  [
    'smtp_settings.tested',
    ['host', 'port', 'security_mode', 'is_enabled', 'test_status', 'error_class'],
  ],
  [
    'email_template.created',
    ['template_id', 'slug', 'category', 'version', 'include_html_part', 'is_active'],
  ],
  [
    'email_template.updated',
    [
      'template_id',
      'slug',
      'category',
      'version',
      'include_html_part',
      'is_active',
      'changed_fields',
    ],
  ],
  ['email_template.archived', ['template_id', 'slug', 'category', 'version']],
  [
    'automation.created',
    ['automation_id', 'trigger_type', 'project_type_filter', 'action_count', 'is_enabled'],
  ],
  [
    'automation.updated',
    ['automation_id', 'trigger_type', 'changed_fields', 'action_count', 'is_enabled'],
  ],
  ['automation.enabled', ['automation_id', 'trigger_type', 'resumed_run_count']],
  ['automation.paused', ['automation_id', 'trigger_type', 'held_run_count']],
  ['automation.deleted', ['automation_id', 'trigger_type', 'cancelled_run_count']],
  [
    'automation.executed',
    [
      'automation_id',
      'automation_run_id',
      'project_id',
      'client_id',
      'trigger_type',
      'chain_depth',
      'action_count',
    ],
  ],
  [
    'automation.skipped',
    [
      'automation_id',
      'automation_run_id',
      'project_id',
      'client_id',
      'trigger_type',
      'skip_reason',
      'chain_depth',
    ],
  ],
  [
    'automation.failed',
    [
      'automation_id',
      'automation_run_id',
      'project_id',
      'client_id',
      'trigger_type',
      'error_code',
      'error_class',
      'attempts',
    ],
  ],
  [
    'automation.run_cancelled',
    ['automation_id', 'automation_run_id', 'project_id', 'client_id', 'reason'],
  ],
  [
    'automation.run_retried',
    ['automation_id', 'automation_run_id', 'project_id', 'client_id', 'attempts'],
  ],
  [
    'email.sent',
    [
      'email_message_id',
      'email_template_id',
      'template_version',
      'automation_run_id',
      'project_id',
      'client_id',
      'recipient_role',
      'category',
      'locale',
    ],
  ],
  [
    'email.suppressed',
    [
      'email_message_id',
      'email_template_id',
      'automation_run_id',
      'project_id',
      'client_id',
      'recipient_role',
      'category',
      'suppression_reason',
    ],
  ],
  [
    'email.failed',
    [
      'email_message_id',
      'email_template_id',
      'automation_run_id',
      'project_id',
      'client_id',
      'recipient_role',
      'category',
      'error_class',
      'attempts',
    ],
  ],
  [
    'portal.branding_updated',
    [
      'studio_settings_id',
      'changed_fields',
      'has_accent_hex',
      'magic_link_enabled_default',
      'default_expiry_days',
    ],
  ],
  ['portal.logo_updated', ['studio_settings_id', 'mime_type', 'byte_size', 'exif_stripped']],
  ['portal.logo_removed', ['studio_settings_id', 'had_logo']],
  [
    'portal.link_created',
    ['portal_link_id', 'project_id', 'client_id', 'is_enabled', 'magic_link_enabled', 'has_expiry'],
  ],
  ['portal.link_rotated', ['portal_link_id', 'project_id', 'client_id']],
  ['portal.link_revoked', ['portal_link_id', 'project_id', 'client_id', 'revoked_sessions_count']],
  ['portal.link_invited', ['portal_link_id', 'project_id', 'client_id', 'contact_id', 'locale']],
  [
    'portal.magic_link_requested',
    ['portal_link_id', 'project_id', 'client_id', 'matched_links_count', 'rate_limited'],
  ],
  [
    'portal.session_created',
    ['portal_session_id', 'portal_link_id', 'project_id', 'client_id', 'contact_id'],
  ],
  [
    'portal.session_revoked',
    ['portal_session_id', 'portal_link_id', 'project_id', 'client_id', 'revoke_scope'],
  ],
  [
    'portal.message_sent',
    ['portal_message_id', 'project_id', 'client_id', 'author_role', 'body_length'],
  ],
  [
    'portal.message_received',
    [
      'portal_message_id',
      'project_id',
      'client_id',
      'contact_id',
      'author_role',
      'access_mode',
      'body_length',
    ],
  ],
  [
    'gallery.upload_initialized',
    ['gallery_id', 'upload_id', 'media_type', 'total_bytes', 'total_chunks'],
  ],
  ['gallery.upload_completed', ['gallery_id', 'upload_id', 'asset_id', 'media_type', 'byte_size']],
  ['gallery.upload_aborted', ['gallery_id', 'upload_id']],
  [
    'gallery.poster_uploaded',
    ['gallery_id', 'asset_id', 'mime_type', 'byte_size', 'exif_stripped'],
  ],
]);

/**
 * Validates metadata keys against the action's allowlist.
 * In development and test environments: throws AuditMetadataValidationError on unknown keys.
 * In production: drops unknown keys, logs a warning, and returns the sanitized object.
 */
export function validateAndSanitizeMetadata(
  action: string,
  actorType: ActorType,
  metadata?: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!metadata || typeof metadata !== 'object' || Object.keys(metadata).length === 0) {
    return null;
  }

  // 1. Compute allowed keys set
  const baseAllowed = ACTION_METADATA_ALLOWLIST.get(action) ?? [];
  const allowedSet = new Set<string>(baseAllowed);

  // If actor is an agent or token, always permit agent attribution fields
  if (actorType === 'agent' || actorType === 'token') {
    for (const key of AGENT_ATTRIBUTION_KEYS) {
      allowedSet.add(key);
    }
  }

  // 2. Identify forbidden keys
  const keys = Object.keys(metadata);
  const forbiddenKeys = keys.filter((key) => !allowedSet.has(key));

  if (forbiddenKeys.length === 0) {
    return metadata;
  }

  // 3. Dev / Test: fail fast with typed error
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    throw new AuditMetadataValidationError(action, forbiddenKeys);
  }

  // 4. Production: drop unauthorized keys and warn
  logger.warn(
    {
      action,
      actorType,
      droppedKeys: forbiddenKeys,
    },
    'Dropped unauthorized audit metadata keys in production',
  );

  const sanitized = Object.fromEntries(
    Object.entries(metadata).filter(([key]) => allowedSet.has(key)),
  );

  return Object.keys(sanitized).length > 0 ? sanitized : null;
}
