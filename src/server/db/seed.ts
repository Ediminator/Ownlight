import { db as defaultDb, type DbClient } from '@/server/db/client';
import { seedDefaultPipelineStages } from '@/server/db/seeds/pipeline-stages';
import { seedDefaultCalendarData } from '@/server/db/seeds/calendar';
import { seedPackagesAndCatalogue, type SeedResult } from '@/server/db/seeds/packages';
import { seedProposals, type SeedProposalsResult } from '@/server/db/seeds/proposals';
import { seedContracts, type SeedContractTemplatesResult } from '@/server/db/seeds/contracts';
import {
  seedQuestionnaireTemplates,
  type SeedQuestionnaireTemplatesResult,
} from '@/server/questionnaires/seed-templates';
import {
  seedEmailTemplates,
  type SeedEmailTemplatesResult,
} from '@/server/db/seeds/email-templates';
import {
  seedWorkflowAutomations,
  type SeedWorkflowAutomationsResult,
} from '@/server/db/seeds/automations';

export {
  seedPackagesAndCatalogue,
  seedDefaultPipelineStages,
  seedDefaultCalendarData,
  seedProposals,
  seedContracts,
  seedQuestionnaireTemplates,
  seedEmailTemplates,
  seedWorkflowAutomations,
};

/**
 * Master synthetic seed script (TASK-0056 / TASK-0058 / TASK-0064 / TASK-0077 / TASK-0097 / TASK-0098).
 * Seeds pipeline stages, calendar defaults, photography packages, catalogue add-ons,
 * sample proposals, contract templates, questionnaire templates, email templates,
 * and paused-by-default starter workflow automations.
 */
export async function seedAll(tx: DbClient = defaultDb): Promise<{
  packagesResult: SeedResult;
  proposalsResult: SeedProposalsResult;
  contractsResult: SeedContractTemplatesResult;
  questionnairesResult: SeedQuestionnaireTemplatesResult;
  emailTemplatesResult: SeedEmailTemplatesResult;
  automationsResult: SeedWorkflowAutomationsResult;
}> {
  await seedDefaultPipelineStages(tx);
  await seedDefaultCalendarData(tx);
  const packagesResult = await seedPackagesAndCatalogue(tx);
  const proposalsResult = await seedProposals(tx);
  const contractsResult = await seedContracts(tx);
  const questionnairesResult = await seedQuestionnaireTemplates(tx);
  const emailTemplatesResult = await seedEmailTemplates(tx);
  const automationsResult = await seedWorkflowAutomations(tx);
  return {
    packagesResult,
    proposalsResult,
    contractsResult,
    questionnairesResult,
    emailTemplatesResult,
    automationsResult,
  };
}

export const seedDatabase = seedAll;
