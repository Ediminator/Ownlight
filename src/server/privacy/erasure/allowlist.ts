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
    tableName: 'questionnaires',
    reason:
      'Client questionnaires assigned to projects. Full GDPR Art. 17 erasure provider (questionnairesErasureProvider) and retention policy are scheduled in TASK-0079 as part of Epic E7.',
  },
  {
    tableName: 'questionnaire_files',
    reason:
      'Client-uploaded questionnaire attachments in private storage. Full GDPR Art. 17 erasure provider with storage object deletion is scheduled in TASK-0079 as part of Epic E7.',
  },
];
