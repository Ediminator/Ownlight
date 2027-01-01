import 'server-only';
import type { DbClient } from '@/server/db/client';
import { logger } from '@/server/log';

export type PortalExtensionSectionId = 'gallery' | 'invoices';

export interface PortalSectionContext {
  projectId: string;
  clientId: string;
  portalLinkId: string;
  locale: 'en' | 'de';
  accessMode: 'token' | 'session';
  assetBasePath: string;
}

export interface PortalSectionSummary {
  id: PortalExtensionSectionId;
  badgeCount?: number;
  hasContent: boolean;
  labelKey: string;
}

export interface PortalExtensionProvider {
  id: PortalExtensionSectionId;
  getSummary: (ctx: PortalSectionContext, tx: DbClient) => Promise<PortalSectionSummary | null>;
}

const extensionRegistry = new Map<PortalExtensionSectionId, PortalExtensionProvider>();

/**
 * Registers a typed E10/E12 portal extension provider (`'gallery'` or `'invoices'`).
 * Replacing an existing provider with the same `id` is deterministic and idempotent.
 */
export function registerPortalExtensionProvider(provider: PortalExtensionProvider): void {
  extensionRegistry.set(provider.id, provider);
}

/**
 * Returns all currently registered portal extension providers.
 */
export function getRegisteredPortalExtensionProviders(): PortalExtensionProvider[] {
  return Array.from(extensionRegistry.values());
}

/**
 * Clears all registered portal extension providers (for test isolation).
 */
export function resetPortalExtensionRegistry(): void {
  extensionRegistry.clear();
}

/**
 * Resolves project-scoped extension summaries for all registered providers,
 * returning only active providers with `hasContent: true` (ADR-0022 §6 / AC-5).
 */
export async function getPortalExtensionSummaries(
  ctx: PortalSectionContext,
  db: DbClient,
): Promise<PortalSectionSummary[]> {
  const providers = getRegisteredPortalExtensionProviders();
  if (providers.length === 0) {
    return [];
  }

  const summaries: PortalSectionSummary[] = [];

  for (const provider of providers) {
    try {
      const summary = await provider.getSummary(ctx, db);
      if (summary?.hasContent) {
        summaries.push(summary);
      }
    } catch (err) {
      logger.warn(
        {
          providerId: provider.id,
          projectId: ctx.projectId,
          errorClass: err instanceof Error ? err.name : 'UnknownError',
        },
        'Portal extension provider summary lookup failed; skipping section',
      );
    }
  }

  return summaries;
}
