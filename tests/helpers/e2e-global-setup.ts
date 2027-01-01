import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { seedDemo } from '../../scripts/seed-demo.mjs';
import { seedAllE2eInquiryForms } from './e2e-inquiry-helper';
import { seedAllE2eLeads } from './e2e-leads-helper';
import { seedAllE2eProjects } from './e2e-projects-helper';
import { seedAllE2eCalendar } from './e2e-calendar-helper';
import { seedAllE2eProposals } from './e2e-proposals-helper';
import { seedAllE2eContracts } from './e2e-contracts-helper';
import {
  seedAllE2eQuestionnaireTemplates,
  seedCompletedE2eQuestionnaire,
  seedPublicStateE2eQuestionnaires,
} from './e2e-questionnaires-helper';
import { seedEmailTemplates } from '../../src/server/db/seeds/email-templates';
import { seedWorkflowAutomations } from '../../src/server/db/seeds/automations';
import { seedAllE2eAutomationLogsAndTimeline } from './e2e-automations-helper';
import { seedAllE2ePortalData } from './e2e-portal-helper';
import type { DbClient } from '../../src/server/db/client';

export const E2E_OWNER_EMAIL = 'owner@example.com';
export const E2E_OWNER_PASSWORD = 'ValidOwnerPassword123!';

export default async function globalSetup() {
  const dbDir = path.resolve('./.pglite-e2e');
  fs.rmSync(dbDir, { recursive: true, force: true });

  const pglite = new PGlite(dbDir);
  await pglite.waitReady;

  const drizzleDir = path.resolve('./drizzle');
  const sqlFiles = fs
    .readdirSync(drizzleDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of sqlFiles) {
    const sql = fs.readFileSync(path.join(drizzleDir, file), 'utf8');
    await pglite.exec(sql);
  }

  // Seed demo data (clients, contacts, addresses, tags, studio settings)
  const dbClient = drizzle(pglite);
  await seedDemo({
    dbClient,
    seed: 42,
    forceDemo: true,
    nodeEnv: 'test',
  });

  // Seed inquiry forms for public inquiry E2E tests (TASK-0027)
  await seedAllE2eInquiryForms(pglite);

  // Seed sample leads for lead inbox and management UI E2E tests (TASK-0031)
  await seedAllE2eLeads(pglite);

  // Seed sample projects and tasks for kanban pipeline board UI E2E tests (TASK-0036)
  await seedAllE2eProjects(pglite);

  // Seed calendar defaults (booking types & availability schedules) for booking E2E tests (TASK-0044)
  await seedAllE2eCalendar(pglite);

  // Seed proposal packages, catalogue add-ons, and draft proposals (TASK-0061)
  await seedAllE2eProposals(pglite);

  // Seed E2E contract templates and countersign test contract (TASK-0069)
  await seedAllE2eContracts(pglite);

  // Seed built-in questionnaire templates for settings UI E2E tests (TASK-0082)
  await seedAllE2eQuestionnaireTemplates(pglite);
  await seedCompletedE2eQuestionnaire(pglite);
  await seedPublicStateE2eQuestionnaires(pglite);

  // Seed 6 bilingual starter email templates for /settings/emails E2E tests (TASK-0102)
  await seedEmailTemplates(dbClient as unknown as DbClient);

  // Seed 5 paused-by-default starter workflow automations for /automations E2E tests (TASK-0103)
  await seedWorkflowAutomations(dbClient as unknown as DbClient);

  // Seed terminal/failed runs, metadata-only email logs, and E3/E4/E8 timeline events (TASK-0104)
  await seedAllE2eAutomationLogsAndTimeline(pglite);

  // Seed unread client portal messages & E9 ClientTimeline events on E2E_PROJECT_DELIVERED_ID (TASK-0112)
  await seedAllE2ePortalData(pglite);

  await pglite.close();
}
