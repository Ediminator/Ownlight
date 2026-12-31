/**
 * Allowlist of tables containing client_id or contact_id columns
 * that are intentionally not erased by a domain erasure provider.
 *
 * Every entry must provide a concrete, documented justification.
 */

export interface ErasureCoverageExemption {
  tableName: string;
  reason: string;
}

export const ERASURE_COVERAGE_ALLOWLIST: readonly ErasureCoverageExemption[] = [
  {
    tableName: 'portal_links',
    reason:
      'Client portal link metadata (client_id). Full zero-exemption Art. 17 erasure provider is scheduled in TASK-0108 as part of Epic E9.',
  },
  {
    tableName: 'portal_magic_link_tokens',
    reason:
      'Client portal magic-link authentication tokens (client_id, contact_id). Full zero-exemption Art. 17 erasure provider is scheduled in TASK-0108 as part of Epic E9.',
  },
  {
    tableName: 'portal_sessions',
    reason:
      'Client portal magic-link sessions (client_id, contact_id). Full zero-exemption Art. 17 erasure provider is scheduled in TASK-0108 as part of Epic E9.',
  },
  {
    tableName: 'portal_messages',
    reason:
      'Client portal plain-text messages (client_id, contact_id). Full zero-exemption Art. 17 erasure provider is scheduled in TASK-0108 as part of Epic E9.',
  },
  {
    tableName: 'unsubscribe_tokens',
    reason:
      'Self-service marketing unsubscribe tokens (client_id, contact_id). Full zero-exemption Art. 17 erasure provider is scheduled in TASK-0108 as part of Epic E9.',
  },
];
