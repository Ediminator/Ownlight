import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { isTable } from 'drizzle-orm';
import { getTableConfig, pgTable, uuid, text } from 'drizzle-orm/pg-core';
import * as schema from '@/server/db/schema';
import { getErasureProviders } from '@/server/privacy/erasure/registry';
import { ERASURE_COVERAGE_ALLOWLIST } from '@/server/privacy/erasure/allowlist';

/**
 * Helper to extract table names with client_id or contact_id from a schema dictionary.
 */
function findTablesWithSubjectReferences(schemaObj: object): {
  tableName: string;
  columns: string[];
}[] {
  const result: { tableName: string; columns: string[] }[] = [];
  const visitedNames = new Set<string>();

  for (const value of Object.values(schemaObj)) {
    if (isTable(value)) {
      const config = getTableConfig(value);
      if (visitedNames.has(config.name)) continue;
      visitedNames.add(config.name);

      const refColumns = config.columns
        .map((col) => col.name)
        .filter((colName) => colName === 'client_id' || colName === 'contact_id');

      if (refColumns.length > 0) {
        result.push({
          tableName: config.name,
          columns: refColumns,
        });
      }
    }
  }

  return result;
}

/**
 * Checks whether a given list of tables is fully covered by erasure providers or allowlist.
 * Returns the list of unmapped table names.
 */
function checkCoverage(
  tables: { tableName: string; columns: string[] }[],
  coveredTables: ReadonlySet<string>,
  allowlistedTables: ReadonlySet<string>,
): string[] {
  const unmapped: string[] = [];
  for (const t of tables) {
    if (!coveredTables.has(t.tableName) && !allowlistedTables.has(t.tableName)) {
      unmapped.push(t.tableName);
    }
  }
  return unmapped;
}

describe('TASK-0016: Erasure schema coverage (AC-8)', () => {
  it('AC-8: all schema tables with client_id or contact_id are covered by erasure providers or allowlist', () => {
    const subjectTables = findTablesWithSubjectReferences(schema);
    expect(subjectTables.length).toBeGreaterThan(0);

    const providers = getErasureProviders();
    const coveredTables = new Set(providers.flatMap((p) => p.coveredTables));
    const allowlistedTables = new Set(ERASURE_COVERAGE_ALLOWLIST.map((e) => e.tableName));

    const unmapped = checkCoverage(subjectTables, coveredTables, allowlistedTables);

    expect(
      unmapped,
      `Unmapped tables containing client_id or contact_id columns found: ${unmapped.join(', ')}. ` +
        `Every table with client_id or contact_id must either have an active erasure provider or an explicit entry in ERASURE_COVERAGE_ALLOWLIST.`,
    ).toEqual([]);
  });

  it('AC-6: proposals and proposal_line_items tables pass full erasure verification with zero exemptions', () => {
    const providers = getErasureProviders();
    const coveredTables = new Set(providers.flatMap((p) => p.coveredTables));
    expect(coveredTables.has('proposals')).toBe(true);
    expect(coveredTables.has('proposal_line_items')).toBe(true);

    const proposalExemptions = ERASURE_COVERAGE_ALLOWLIST.filter(
      (e) => e.tableName === 'proposals' || e.tableName === 'proposal_line_items',
    );
    expect(proposalExemptions).toHaveLength(0);
  });

  it('TASK-0066: contracts table passes full erasure verification with zero exemptions', () => {
    const providers = getErasureProviders();
    const coveredTables = new Set(providers.flatMap((p) => p.coveredTables));
    expect(coveredTables.has('contracts')).toBe(true);

    const contractExemptions = ERASURE_COVERAGE_ALLOWLIST.filter(
      (e) => e.tableName === 'contracts',
    );
    expect(contractExemptions).toHaveLength(0);
  });

  it('AC-6: questionnaires, questionnaire_responses, and questionnaire_files pass full erasure verification with zero exemptions', () => {
    const providers = getErasureProviders();
    const coveredTables = new Set(providers.flatMap((p) => p.coveredTables));
    expect(coveredTables.has('questionnaires')).toBe(true);
    expect(coveredTables.has('questionnaire_responses')).toBe(true);
    expect(coveredTables.has('questionnaire_files')).toBe(true);

    const questionnaireExemptions = ERASURE_COVERAGE_ALLOWLIST.filter(
      (e) =>
        e.tableName === 'questionnaires' ||
        e.tableName === 'questionnaire_responses' ||
        e.tableName === 'questionnaire_files',
    );
    expect(questionnaireExemptions).toHaveLength(0);
  });

  it('AC-2: automation_runs and email_messages pass full erasure verification with zero exemptions', () => {
    const providers = getErasureProviders();
    const coveredTables = new Set(providers.flatMap((p) => p.coveredTables));
    expect(coveredTables.has('automation_runs')).toBe(true);
    expect(coveredTables.has('email_messages')).toBe(true);

    const automationExemptions = ERASURE_COVERAGE_ALLOWLIST.filter(
      (e) => e.tableName === 'automation_runs' || e.tableName === 'email_messages',
    );
    expect(automationExemptions).toHaveLength(0);

    const ids = providers.map((p) => p.id);
    expect(ids.indexOf('automations')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('automations')).toBeLessThan(ids.indexOf('projects'));
  });

  it('AC-1: all 5 E9 portal tables pass full erasure verification with zero exemptions and run before projectsErasureProvider', () => {
    const portalTables = [
      'portal_links',
      'portal_magic_link_tokens',
      'portal_sessions',
      'portal_messages',
      'unsubscribe_tokens',
    ] as const;

    const providers = getErasureProviders();
    const portalProvider = providers.find((p) => p.id === 'portal');
    expect(portalProvider).toBeDefined();
    expect(portalProvider?.category).toBe('client_portal');

    const coveredTables = new Set(providers.flatMap((p) => p.coveredTables));
    for (const table of portalTables) {
      expect(coveredTables.has(table)).toBe(true);
    }

    const portalExemptions = ERASURE_COVERAGE_ALLOWLIST.filter((e) =>
      (portalTables as readonly string[]).includes(e.tableName),
    );
    expect(portalExemptions).toHaveLength(0);

    const ids = providers.map((p) => p.id);
    expect(ids.indexOf('portal')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('portal')).toBeLessThan(ids.indexOf('projects'));
  });

  it('AC-8: fails naming the unmapped table when a fixture table with client_id is not covered', () => {
    // Define a test-only fixture table with a client_id column
    const fixtureUnmappedTable = pgTable('fixture_unmapped_erasure_client', {
      id: uuid('id').primaryKey(),
      clientId: uuid('client_id').notNull(),
      extraPersonalData: text('extra_personal_data'),
    });

    const mockSchema = {
      fixtureUnmappedTable,
    };

    const fixtureTables = findTablesWithSubjectReferences(mockSchema);
    expect(fixtureTables).toHaveLength(1);
    expect(fixtureTables[0]?.tableName).toBe('fixture_unmapped_erasure_client');

    const providers = getErasureProviders();
    const coveredTables = new Set(providers.flatMap((p) => p.coveredTables));
    const allowlistedTables = new Set(ERASURE_COVERAGE_ALLOWLIST.map((e) => e.tableName));

    const unmapped = checkCoverage(fixtureTables, coveredTables, allowlistedTables);

    expect(unmapped).toContain('fixture_unmapped_erasure_client');
    expect(() => {
      if (unmapped.length > 0) {
        throw new Error(`Unmapped tables found: ${unmapped.join(', ')}`);
      }
    }).toThrow(/fixture_unmapped_erasure_client/);
  });

  it('AC-8: fails naming the unmapped table when a fixture table with contact_id is not covered', () => {
    // Define a test-only fixture table with a contact_id column
    const fixtureContactTable = pgTable('fixture_unmapped_erasure_contact', {
      id: uuid('id').primaryKey(),
      contactId: uuid('contact_id').notNull(),
    });

    const mockSchema = {
      fixtureContactTable,
    };

    const fixtureTables = findTablesWithSubjectReferences(mockSchema);
    const coveredTables = new Set(getErasureProviders().flatMap((p) => p.coveredTables));
    const allowlistedTables = new Set(ERASURE_COVERAGE_ALLOWLIST.map((e) => e.tableName));

    const unmapped = checkCoverage(fixtureTables, coveredTables, allowlistedTables);

    expect(unmapped).toContain('fixture_unmapped_erasure_contact');
  });

  it('AC-8: passes when a fixture table is properly registered or added to the allowlist with reason', () => {
    const fixtureTable = pgTable('fixture_allowed_erasure_table', {
      id: uuid('id').primaryKey(),
      clientId: uuid('client_id').notNull(),
    });

    const mockSchema = { fixtureTable };
    const fixtureTables = findTablesWithSubjectReferences(mockSchema);

    const coveredTables = new Set<string>();
    const allowlist = [
      {
        tableName: 'fixture_allowed_erasure_table',
        reason:
          'Statutory financial accounting audit reference not subject to Art. 17 right to erasure.',
      },
    ];

    expect(allowlist[0]?.reason.trim().length).toBeGreaterThan(10);

    const allowlistedTables = new Set(allowlist.map((e) => e.tableName));
    const unmapped = checkCoverage(fixtureTables, coveredTables, allowlistedTables);

    expect(unmapped).toHaveLength(0);
  });
});
