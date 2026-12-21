import 'server-only';
import type { DbClient } from '@/server/db/client';
import type { EmailTemplate, EmailTemplateCategory } from '@/server/db/schema/automations';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { getStudioSettings } from '@/server/settings/repo';
import type { ContractMergeData } from '@/lib/contracts/merge-tokens';
import { renderEmailTemplate } from '@/lib/email/template-renderer';
import {
  listEmailTemplates,
  getEmailTemplateById,
  createEmailTemplate,
  updateEmailTemplate,
  archiveEmailTemplate,
} from './templates-repo';
import {
  listEmailTemplatesSchema,
  createEmailTemplateSchema,
  updateEmailTemplateSchema,
  duplicateEmailTemplateActionSchema,
  previewEmailTemplateSchema,
  type ListEmailTemplatesInput,
  type CreateEmailTemplateInput,
  type UpdateEmailTemplateInput,
  type DuplicateEmailTemplateActionInput,
  type PreviewEmailTemplateInput,
} from './templates-schema';

export interface LocalizedEmailPreview {
  subject: string;
  text: string;
  html?: string;
  unmappedTokens: string[];
}

export interface EmailTemplatePreviewResult {
  includeHtmlPart: boolean;
  category: EmailTemplateCategory;
  en: LocalizedEmailPreview;
  de: LocalizedEmailPreview;
}

const DEFAULT_PREVIEW_SAMPLE_DATA: ContractMergeData = {
  client: {
    name: 'Emma & Liam',
    email: 'emma@example.com',
  },
  project: {
    title: 'Summer Garden Wedding',
    type: 'wedding',
    stage: 'Booked',
  },
  shoot: {
    date: '2026-08-15',
    time: '14:00',
    timezone: 'Europe/Berlin',
    location: 'Botanical Conservatory',
    address: '123 Park Lane, Berlin',
  },
  package: {
    name: 'Full Day Wedding Coverage',
  },
  studio: {
    name: 'Lumière Photo Studio',
    email: 'studio@example.org',
  },
  questionnaire: {
    title: 'Wedding Day Timeline',
    due_date: '2026-08-01',
  },
};

function deriveDuplicateName(sourceName: string): string {
  const suffix = ' (Copy)';
  const maxBaseLength = 150 - suffix.length;
  const trimmed = sourceName.trim();
  const base = trimmed.length > maxBaseLength ? trimmed.slice(0, maxBaseLength).trimEnd() : trimmed;
  return `${base}${suffix}`;
}

function deriveUniqueDuplicateSlug(sourceSlug: string, existingSlugs: ReadonlySet<string>): string {
  const suffix = '-copy';
  const maxBaseLength = 100 - suffix.length;
  const rawBase =
    sourceSlug.length > maxBaseLength
      ? sourceSlug.slice(0, maxBaseLength).replace(/-+$/, '')
      : sourceSlug;
  const baseCandidate = `${rawBase || 'template'}${suffix}`;
  if (!existingSlugs.has(baseCandidate)) {
    return baseCandidate;
  }

  for (let idx = 2; idx < 1000; idx += 1) {
    const numSuffix = `-${String(idx)}`;
    const maxPrefixLength = 100 - numSuffix.length;
    const prefix =
      baseCandidate.length > maxPrefixLength
        ? baseCandidate.slice(0, maxPrefixLength).replace(/-+$/, '')
        : baseCandidate;
    const candidate = `${prefix}${numSuffix}`;
    if (!existingSlugs.has(candidate)) {
      return candidate;
    }
  }

  return `${baseCandidate.slice(0, 88)}-${String(Date.now()).slice(-10)}`;
}

function mergeSampleData(
  base: ContractMergeData,
  overrides?: PreviewEmailTemplateInput['sampleData'],
  studioNameFallback?: string,
): ContractMergeData {
  return {
    client: { ...base.client, ...overrides?.client },
    project: { ...base.project, ...overrides?.project },
    shoot: { ...base.shoot, ...overrides?.shoot },
    package: { ...base.package, ...overrides?.package },
    studio: {
      ...base.studio,
      ...(studioNameFallback ? { name: studioNameFallback } : {}),
      ...overrides?.studio,
    },
    contract: { ...base.contract, ...overrides?.contract },
    questionnaire: { ...base.questionnaire, ...overrides?.questionnaire },
  };
}

export async function listEmailTemplatesService(
  rawInput?: ListEmailTemplatesInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate[]> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = listEmailTemplatesSchema.parse(rawInput ?? {});
  return listEmailTemplates(parsed, auth, client);
}

export async function getEmailTemplateByIdService(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return getEmailTemplateById(id, auth, client);
}

export async function createEmailTemplateService(
  rawInput: CreateEmailTemplateInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = createEmailTemplateSchema.parse(rawInput);
  return createEmailTemplate(parsed, auth, client);
}

export async function updateEmailTemplateService(
  id: string,
  rawInput: UpdateEmailTemplateInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = updateEmailTemplateSchema.parse(rawInput);
  return updateEmailTemplate(id, parsed, auth, client);
}

/**
 * Duplicates an existing email template into a new non-system, active, version-1 copy.
 * Strictly requires authenticated studio owner.
 */
export async function duplicateEmailTemplateService(
  rawInput: DuplicateEmailTemplateActionInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const { id, name, slug } = duplicateEmailTemplateActionSchema.parse(rawInput);

  const source = await getEmailTemplateById(id, auth, client);
  const existingTemplates = await listEmailTemplates({}, auth, client);
  const existingSlugs = new Set(existingTemplates.map((tpl) => tpl.slug));

  const resolvedName = name ?? deriveDuplicateName(source.name);
  const resolvedSlug = slug ?? deriveUniqueDuplicateSlug(source.slug, existingSlugs);

  return createEmailTemplate(
    {
      slug: resolvedSlug,
      name: resolvedName,
      category: source.category,
      description: source.description,
      subjectEn: source.subjectEn,
      subjectDe: source.subjectDe,
      bodyEn: source.bodyEn,
      bodyDe: source.bodyDe,
      includeHtmlPart: source.includeHtmlPart,
      isActive: true,
    },
    auth,
    client,
  );
}

export async function archiveEmailTemplateService(
  id: string,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplate> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  return archiveEmailTemplate(id, auth, client);
}

/**
 * Renders live EN & DE email previews using the isomorphic merge & Markdown renderer.
 * Omits `html` whenever `includeHtmlPart === false`.
 * Strictly requires authenticated studio owner.
 */
export async function previewEmailTemplateService(
  rawInput: PreviewEmailTemplateInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<EmailTemplatePreviewResult> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = previewEmailTemplateSchema.parse(rawInput);

  let source: EmailTemplate | null = null;
  if (parsed.templateId) {
    source = await getEmailTemplateById(parsed.templateId, auth, client);
  }

  const subjectEn = parsed.subjectEn ?? source?.subjectEn ?? '';
  const subjectDe = parsed.subjectDe ?? source?.subjectDe ?? '';
  const bodyEn = parsed.bodyEn ?? source?.bodyEn ?? '';
  const bodyDe = parsed.bodyDe ?? source?.bodyDe ?? '';
  const includeHtmlPart = parsed.includeHtmlPart ?? source?.includeHtmlPart ?? true;
  const category = parsed.category ?? source?.category ?? 'transactional';

  let studioName = DEFAULT_PREVIEW_SAMPLE_DATA.studio?.name ?? 'Photo Studio';
  try {
    const settings = await getStudioSettings(client);
    if (settings.studio_name) {
      studioName = settings.studio_name;
    }
  } catch {
    // Fallback cleanly if studio_settings is unavailable
  }

  const mergedData = mergeSampleData(DEFAULT_PREVIEW_SAMPLE_DATA, parsed.sampleData, studioName);
  const resolvedStudioName =
    typeof mergedData.studio?.name === 'string' && mergedData.studio.name.trim()
      ? mergedData.studio.name
      : studioName;

  const enRendered = renderEmailTemplate({
    subjectTemplate: subjectEn,
    bodyTemplate: bodyEn,
    data: mergedData,
    includeHtmlPart,
    locale: 'en',
    studioName: resolvedStudioName,
    keepUnmappedTokens: true,
  });

  const deRendered = renderEmailTemplate({
    subjectTemplate: subjectDe,
    bodyTemplate: bodyDe,
    data: mergedData,
    includeHtmlPart,
    locale: 'de',
    studioName: resolvedStudioName,
    keepUnmappedTokens: true,
  });

  return {
    includeHtmlPart,
    category,
    en: {
      subject: enRendered.subject,
      text: enRendered.text,
      ...(enRendered.html !== undefined ? { html: enRendered.html } : {}),
      unmappedTokens: enRendered.unmappedTokens,
    },
    de: {
      subject: deRendered.subject,
      text: deRendered.text,
      ...(deRendered.html !== undefined ? { html: deRendered.html } : {}),
      unmappedTokens: deRendered.unmappedTokens,
    },
  };
}
