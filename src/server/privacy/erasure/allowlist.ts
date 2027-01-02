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
    tableName: 'galleries',
    reason:
      'Temporary Epic E10 schema-continuity exemption during TASK-0117–TASK-0120; zero-exemption galleryErasureProvider removes this entry in TASK-0121.',
  },
  {
    tableName: 'gallery_assets',
    reason:
      'Temporary Epic E10 schema-continuity exemption during TASK-0117–TASK-0120; zero-exemption galleryErasureProvider removes this entry in TASK-0121.',
  },
  {
    tableName: 'gallery_selections',
    reason:
      'Temporary Epic E10 schema-continuity exemption during TASK-0117–TASK-0120; zero-exemption galleryErasureProvider removes this entry in TASK-0121.',
  },
  {
    tableName: 'gallery_comments',
    reason:
      'Temporary Epic E10 schema-continuity exemption during TASK-0117–TASK-0120; zero-exemption galleryErasureProvider removes this entry in TASK-0121.',
  },
  {
    tableName: 'gallery_access_sessions',
    reason:
      'Temporary Epic E10 schema-continuity exemption during TASK-0117–TASK-0120; zero-exemption galleryErasureProvider removes this entry in TASK-0121.',
  },
];
