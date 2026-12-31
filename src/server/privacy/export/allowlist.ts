/**
 * Allowlist of tables containing client_id or contact_id columns
 * that are intentionally not exported by a domain export provider.
 *
 * Every entry must provide a concrete, documented justification.
 */

export interface ExportCoverageExemption {
  tableName: string;
  reason: string;
}

export const EXPORT_COVERAGE_ALLOWLIST: readonly ExportCoverageExemption[] = [
  {
    tableName: 'google_contacts_outbox',
    reason:
      'Internal ephemeral queue for asynchronous Google Contacts API operations, containing no independent personal data not already reflected in client_contacts and google_contacts_links.',
  },
  {
    tableName: 'proposals',
    reason:
      'Commercial proposals and snapshot records. DSAR export provider implementation is scheduled in TASK-0059 as part of Epic E5.',
  },
  {
    tableName: 'portal_links',
    reason:
      'Client portal link metadata (client_id). Full zero-exemption DSAR export provider is scheduled in TASK-0108 as part of Epic E9.',
  },
  {
    tableName: 'portal_magic_link_tokens',
    reason:
      'Client portal magic-link authentication tokens (client_id, contact_id). Full zero-exemption DSAR export provider is scheduled in TASK-0108 as part of Epic E9.',
  },
  {
    tableName: 'portal_sessions',
    reason:
      'Client portal magic-link sessions (client_id, contact_id). Full zero-exemption DSAR export provider is scheduled in TASK-0108 as part of Epic E9.',
  },
  {
    tableName: 'portal_messages',
    reason:
      'Client portal plain-text messages (client_id, contact_id). Full zero-exemption DSAR export provider is scheduled in TASK-0108 as part of Epic E9.',
  },
  {
    tableName: 'unsubscribe_tokens',
    reason:
      'Self-service marketing unsubscribe tokens (client_id, contact_id). Full zero-exemption DSAR export provider is scheduled in TASK-0108 as part of Epic E9.',
  },
];
