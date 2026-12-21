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

export {
  seedPackagesAndCatalogue,
  seedDefaultPipelineStages,
  seedDefaultCalendarData,
  seedProposals,
  seedContracts,
  seedQuestionnaireTemplates,
  seedEmailTemplates,
};

/**
 * Master synthetic seed script (TASK-0056 / TASK-0058 / TASK-0064 / TASK-0077).
 * Seeds pipeline stages, calendar defaults, photography packages, catalogue add-ons,
 * sample proposals, contract templates, and questionnaire templates.
 */
export async function seedAll(tx: DbClient = defaultDb): Promise<{
  packagesResult: SeedResult;
  proposalsResult: SeedProposalsResult;
  contractsResult: SeedContractTemplatesResult;
  questionnairesResult: SeedQuestionnaireTemplatesResult;
  emailTemplatesResult: SeedEmailTemplatesResult;
}> {
  await seedDefaultPipelineStages(tx);
  await seedDefaultCalendarData(tx);
  const packagesResult = await seedPackagesAndCatalogue(tx);
  const proposalsResult = await seedProposals(tx);
  const contractsResult = await seedContracts(tx);
  const questionnairesResult = await seedQuestionnaireTemplates(tx);
  const emailTemplatesResult = await seedEmailTemplates(tx);
  return {
    packagesResult,
    proposalsResult,
    contractsResult,
    questionnairesResult,
    emailTemplatesResult,
  };
}

export const seedDatabase = seedAll;
