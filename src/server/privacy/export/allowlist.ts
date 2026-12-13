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
    tableName: 'questionnaires',
    reason:
      'Client questionnaires, schema snapshots, and tokens. Full DSAR export provider (questionnairesExportProvider) is scheduled in TASK-0079 as part of Epic E7.',
  },
  {
    tableName: 'questionnaire_files',
    reason:
      'Client-uploaded questionnaire attachments. Full DSAR export provider (questionnairesExportProvider) is scheduled in TASK-0079 as part of Epic E7.',
  },
];
