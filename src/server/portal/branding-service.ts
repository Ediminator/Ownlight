import 'server-only';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { studioSettings, type StudioSettings } from '@/server/db/schema/studio-settings';
import { getStudioSettings as getBaseStudioSettings } from '@/server/settings/repo';
import { audit } from '@/server/audit';
import { resolveRepoAuth, type RepoAuthInput } from '@/server/auth/repo-auth';
import { generateUuidV7 } from '@/lib/id';
import { logger } from '@/server/log';
import type { StorageDriver } from '@/server/storage/driver';
import {
  MAX_PORTAL_LOGO_BYTES,
  BrandingStorageValidationError,
  savePortalLogo,
  deletePortalLogo,
  type PortalLogoAllowedMimeType,
} from '@/server/portal/storage';
import {
  PORTAL_FOREGROUND_LIGHT,
  PORTAL_FOREGROUND_DARK,
  computeContrastRatio,
  resolvePortalBrandAccent,
  safeResolvePortalBrandAccent,
  normalizePortalWelcomeCopy,
  type PortalBrandingForegroundHex,
} from '@/lib/portal/branding';

export const savePortalBrandingSchema = z
  .object({
    brandAccentHex: z.string().nullable().optional(),
    welcomeEn: z.string().max(5000).nullable().optional(),
    welcomeDe: z.string().max(5000).nullable().optional(),
    magicLinkEnabledDefault: z.boolean().optional(),
    defaultExpiryDays: z.number().int().min(1).max(365).nullable().optional(),
  })
  .strict();

export type SavePortalBrandingInput = z.infer<typeof savePortalBrandingSchema>;

export interface PublicPortalBranding {
  studioName: string;
  hasLogo: boolean;
  logoSha256: string | null;
  accentHex: string | null;
  accentFgHex: PortalBrandingForegroundHex | null;
  darkAccentHex: string | null;
  darkAccentFgHex: PortalBrandingForegroundHex | null;
  welcomeText: string | null;
}

export interface PortalBrandingSettings {
  id: string;
  studioName: string;
  hasLogo: boolean;
  logoStorageKey: string | null;
  logoSha256: string | null;
  logoMimeType: PortalLogoAllowedMimeType | null;
  logoByteSize: number | null;
  brandAccentHex: string | null;
  accentFgHex: PortalBrandingForegroundHex | null;
  darkAccentHex: string | null;
  darkAccentFgHex: PortalBrandingForegroundHex | null;
  welcomeEn: string | null;
  welcomeDe: string | null;
  magicLinkEnabledDefault: boolean;
  defaultExpiryDays: number | null;
  updatedAt: Date;
}

export interface PortalLogoStorageOptions {
  driver?: StorageDriver;
  storageDir?: string;
}

export interface UploadPortalLogoInput extends PortalLogoStorageOptions {
  rawBuffer: Uint8Array | Buffer;
}

function selectDarkForegroundHex(darkAccentHex: string): PortalBrandingForegroundHex {
  const lightRatio = computeContrastRatio(darkAccentHex, PORTAL_FOREGROUND_LIGHT);
  const darkRatio = computeContrastRatio(darkAccentHex, PORTAL_FOREGROUND_DARK);
  return lightRatio >= darkRatio ? PORTAL_FOREGROUND_LIGHT : PORTAL_FOREGROUND_DARK;
}

function deriveAccentPresentation(rawAccentHex: string | null): {
  accentHex: string | null;
  accentFgHex: PortalBrandingForegroundHex | null;
  darkAccentHex: string | null;
  darkAccentFgHex: PortalBrandingForegroundHex | null;
} {
  if (!rawAccentHex) {
    return {
      accentHex: null,
      accentFgHex: null,
      darkAccentHex: null,
      darkAccentFgHex: null,
    };
  }

  const resolved = safeResolvePortalBrandAccent(rawAccentHex);
  if (!resolved.ok) {
    return {
      accentHex: null,
      accentFgHex: null,
      darkAccentHex: null,
      darkAccentFgHex: null,
    };
  }

  return {
    accentHex: resolved.value.accentHex,
    accentFgHex: resolved.value.foregroundHex,
    darkAccentHex: resolved.value.darkAccentHex,
    darkAccentFgHex: selectDarkForegroundHex(resolved.value.darkAccentHex),
  };
}

function mapStudioSettingsToPortalBranding(row: StudioSettings): PortalBrandingSettings {
  const hasLogo = Boolean(
    row.portal_logo_storage_key && row.portal_logo_sha256 && row.portal_logo_mime_type,
  );
  const accent = deriveAccentPresentation(row.portal_brand_accent_hex);

  return {
    id: row.id,
    studioName: row.studio_name,
    hasLogo,
    logoStorageKey: hasLogo ? row.portal_logo_storage_key : null,
    logoSha256: hasLogo ? row.portal_logo_sha256 : null,
    logoMimeType: hasLogo && row.portal_logo_mime_type ? row.portal_logo_mime_type : null,
    logoByteSize: hasLogo ? row.portal_logo_byte_size : null,
    brandAccentHex: accent.accentHex,
    accentFgHex: accent.accentFgHex,
    darkAccentHex: accent.darkAccentHex,
    darkAccentFgHex: accent.darkAccentFgHex,
    welcomeEn: row.portal_welcome_en,
    welcomeDe: row.portal_welcome_de,
    magicLinkEnabledDefault: row.portal_magic_link_enabled_default,
    defaultExpiryDays: row.portal_default_expiry_days,
    updatedAt: row.updated_at,
  };
}

/**
 * Public non-secret portal branding DTO for `/portal`, `/p`, `/c`, `/q`, and studio previews.
 * Selects only public branding columns and never returns secrets or storage keys.
 */
export async function getPublicPortalBranding(
  locale: 'en' | 'de' = 'en',
  client: DbClient = defaultDb,
): Promise<PublicPortalBranding> {
  const [row] = await client
    .select({
      studio_name: studioSettings.studio_name,
      portal_logo_storage_key: studioSettings.portal_logo_storage_key,
      portal_logo_sha256: studioSettings.portal_logo_sha256,
      portal_logo_mime_type: studioSettings.portal_logo_mime_type,
      portal_brand_accent_hex: studioSettings.portal_brand_accent_hex,
      portal_welcome_en: studioSettings.portal_welcome_en,
      portal_welcome_de: studioSettings.portal_welcome_de,
    })
    .from(studioSettings)
    .limit(1);

  if (!row) {
    return {
      studioName: 'Photo Studio',
      hasLogo: false,
      logoSha256: null,
      accentHex: null,
      accentFgHex: null,
      darkAccentHex: null,
      darkAccentFgHex: null,
      welcomeText: null,
    };
  }

  const hasLogo = Boolean(
    row.portal_logo_storage_key && row.portal_logo_sha256 && row.portal_logo_mime_type,
  );
  const accent = deriveAccentPresentation(row.portal_brand_accent_hex);
  const welcomeText =
    locale === 'de'
      ? (row.portal_welcome_de ?? row.portal_welcome_en ?? null)
      : (row.portal_welcome_en ?? row.portal_welcome_de ?? null);

  return {
    studioName: row.studio_name || 'Photo Studio',
    hasLogo,
    logoSha256: hasLogo ? row.portal_logo_sha256 : null,
    accentHex: accent.accentHex,
    accentFgHex: accent.accentFgHex,
    darkAccentHex: accent.darkAccentHex,
    darkAccentFgHex: accent.darkAccentFgHex,
    welcomeText,
  };
}

/**
 * Retrieves studio portal branding configuration (owner-only).
 */
export async function getPortalBrandingSettings(
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PortalBrandingSettings> {
  const { client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const row = await getBaseStudioSettings(client);
  return mapStudioSettingsToPortalBranding(row);
}

/**
 * Updates portal branding settings (WCAG 2.2 AA validated accent hex, localized welcome copy,
 * magic-link default, default expiry) and emits `portal.branding_updated` audit event.
 * Owner-only.
 */
export async function savePortalBranding(
  rawInput: unknown,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PortalBrandingSettings> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const parsed = savePortalBrandingSchema.parse(rawInput);

  let nextAccentHex: string | null | undefined;
  if (parsed.brandAccentHex !== undefined) {
    if (parsed.brandAccentHex === null) {
      nextAccentHex = null;
    } else {
      const resolved = resolvePortalBrandAccent(parsed.brandAccentHex);
      nextAccentHex = resolved.accentHex;
    }
  }

  const nextWelcomeEn =
    parsed.welcomeEn !== undefined ? normalizePortalWelcomeCopy(parsed.welcomeEn) : undefined;
  const nextWelcomeDe =
    parsed.welcomeDe !== undefined ? normalizePortalWelcomeCopy(parsed.welcomeDe) : undefined;

  const current = await getBaseStudioSettings(client);
  const now = new Date();
  const changedFields: string[] = [];

  const updateSet: {
    updated_at: Date;
    portal_brand_accent_hex?: string | null;
    portal_welcome_en?: string | null;
    portal_welcome_de?: string | null;
    portal_magic_link_enabled_default?: boolean;
    portal_default_expiry_days?: number | null;
  } = {
    updated_at: now,
  };

  if (nextAccentHex !== undefined) {
    updateSet.portal_brand_accent_hex = nextAccentHex;
    changedFields.push('portal_brand_accent_hex');
  }
  if (nextWelcomeEn !== undefined) {
    updateSet.portal_welcome_en = nextWelcomeEn;
    changedFields.push('portal_welcome_en');
  }
  if (nextWelcomeDe !== undefined) {
    updateSet.portal_welcome_de = nextWelcomeDe;
    changedFields.push('portal_welcome_de');
  }
  if (parsed.magicLinkEnabledDefault !== undefined) {
    updateSet.portal_magic_link_enabled_default = parsed.magicLinkEnabledDefault;
    changedFields.push('portal_magic_link_enabled_default');
  }
  if (parsed.defaultExpiryDays !== undefined) {
    updateSet.portal_default_expiry_days = parsed.defaultExpiryDays;
    changedFields.push('portal_default_expiry_days');
  }

  const [updated] = await client
    .update(studioSettings)
    .set(updateSet)
    .where(eq(studioSettings.id, current.id))
    .returning();

  if (!updated) {
    throw new Error('Failed to update portal branding settings');
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'portal.branding_updated',
      targetType: 'studio_settings',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        studio_settings_id: updated.id,
        changed_fields: changedFields,
        has_accent_hex: Boolean(updated.portal_brand_accent_hex),
        magic_link_enabled_default: updated.portal_magic_link_enabled_default,
        default_expiry_days: updated.portal_default_expiry_days,
      },
    },
    client,
  );

  return mapStudioSettingsToPortalBranding(updated);
}

/**
 * Validates raster-only studio logo (`PNG`/`JPEG`/`WebP`, `<= 2 MiB`), strips EXIF/GPS/XMP,
 * persists under `branding/`, updates `studio_settings`, deletes any previous logo object,
 * and emits `portal.logo_updated` audit metadata (IDs, MIME, byte size only).
 * Owner-only.
 */
export async function uploadPortalLogo(
  input: UploadPortalLogoInput,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PortalBrandingSettings> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);

  if (input.rawBuffer.byteLength === 0) {
    throw new BrandingStorageValidationError('Uploaded logo file must not be empty');
  }

  const logoId = generateUuidV7();
  const saved = await savePortalLogo({
    logoId,
    rawBuffer: input.rawBuffer,
    maxFileSizeBytes: MAX_PORTAL_LOGO_BYTES,
    driver: input.driver,
    storageDir: input.storageDir,
  });

  const current = await getBaseStudioSettings(client);
  const previousLogoKey = current.portal_logo_storage_key;

  let updated: StudioSettings | undefined;
  try {
    const [row] = await client
      .update(studioSettings)
      .set({
        portal_logo_storage_key: saved.storageKey,
        portal_logo_sha256: saved.sha256,
        portal_logo_mime_type: saved.mimeType,
        portal_logo_byte_size: saved.byteSize,
        updated_at: new Date(),
      })
      .where(eq(studioSettings.id, current.id))
      .returning();

    if (!row) {
      throw new Error('Failed to persist portal logo metadata');
    }
    updated = row;

    await audit(
      {
        actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
        actorId: auth.user.id,
        action: 'portal.logo_updated',
        targetType: 'studio_settings',
        targetId: updated.id,
        outcome: 'success',
        metadata: {
          studio_settings_id: updated.id,
          mime_type: saved.mimeType,
          byte_size: saved.byteSize,
          exif_stripped: saved.exifStripped,
        },
      },
      client,
    );
  } catch (err) {
    // Clean up newly written file on DB/audit failure so storage stays consistent
    try {
      await deletePortalLogo(saved.storageKey, {
        driver: input.driver,
        storageDir: input.storageDir,
      });
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }

  if (previousLogoKey && previousLogoKey !== saved.storageKey) {
    try {
      await deletePortalLogo(previousLogoKey, {
        driver: input.driver,
        storageDir: input.storageDir,
      });
    } catch (err) {
      logger.warn(
        {
          studioSettingsId: updated.id,
          errorClass: err instanceof Error ? err.name : 'UnknownError',
        },
        'Failed to delete previous portal logo object after replacement',
      );
    }
  }

  return mapStudioSettingsToPortalBranding(updated);
}

/**
 * Clears portal logo columns on `studio_settings`, deletes the stored logo object,
 * and emits `portal.logo_removed` audit metadata.
 * Owner-only.
 */
export async function removePortalLogo(
  options?: PortalLogoStorageOptions,
  authOrOptions?: RepoAuthInput,
  explicitClient?: DbClient,
): Promise<PortalBrandingSettings> {
  const { auth, client } = await resolveRepoAuth(authOrOptions, explicitClient);
  const current = await getBaseStudioSettings(client);
  const previousLogoKey = current.portal_logo_storage_key;

  const [updated] = await client
    .update(studioSettings)
    .set({
      portal_logo_storage_key: null,
      portal_logo_sha256: null,
      portal_logo_mime_type: null,
      portal_logo_byte_size: null,
      updated_at: new Date(),
    })
    .where(eq(studioSettings.id, current.id))
    .returning();

  if (!updated) {
    throw new Error('Failed to remove portal logo metadata');
  }

  await audit(
    {
      actorType: auth.authType === 'apiKey' ? 'token' : 'owner',
      actorId: auth.user.id,
      action: 'portal.logo_removed',
      targetType: 'studio_settings',
      targetId: updated.id,
      outcome: 'success',
      metadata: {
        studio_settings_id: updated.id,
        had_logo: Boolean(previousLogoKey),
      },
    },
    client,
  );

  if (previousLogoKey) {
    await deletePortalLogo(previousLogoKey, options);
  }

  return mapStudioSettingsToPortalBranding(updated);
}
