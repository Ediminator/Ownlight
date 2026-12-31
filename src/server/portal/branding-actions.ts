'use server';

import 'server-only';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db as defaultDb, type DbClient } from '@/server/db/client';
import { requireOwner, ForbiddenError, type AuthContext } from '@/server/auth/guards';
import { logger } from '@/server/log';
import type { StorageDriver } from '@/server/storage/driver';
import { MAX_PORTAL_LOGO_BYTES, BrandingStorageValidationError } from '@/server/portal/storage';
import {
  QuestionnaireFileTooLargeError,
  QuestionnaireUploadValidationError,
  UnsupportedUploadTypeError,
  MalformedUploadError,
} from '@/server/questionnaires/exif-strip';
import { PortalBrandingValidationError } from '@/lib/portal/branding';
import {
  savePortalBrandingSchema,
  savePortalBranding,
  uploadPortalLogo,
  removePortalLogo,
  getPortalBrandingSettings,
  type PortalBrandingSettings,
  type PortalLogoStorageOptions,
} from './branding-service';

export type PortalBrandingActionResult<T = unknown> =
  { success: true; data: T } | { success: false; code: string; error: string; fields?: string[] };

export interface PortalBrandingActionOptions extends PortalLogoStorageOptions {
  client?: DbClient;
}

function isDbClientLike(value: unknown): value is DbClient {
  return (
    value !== null &&
    value !== undefined &&
    typeof value === 'object' &&
    ('select' in value || 'query' in value || 'transaction' in value)
  );
}

function resolveActionArgs(
  clientOrOptions?: DbClient | PortalBrandingActionOptions,
  extraOptions?: PortalLogoStorageOptions,
): { client: DbClient; driver?: StorageDriver; storageDir?: string } {
  if (isDbClientLike(clientOrOptions)) {
    return {
      client: clientOrOptions,
      driver: extraOptions?.driver,
      storageDir: extraOptions?.storageDir,
    };
  }
  return {
    client: clientOrOptions?.client ?? defaultDb,
    driver: clientOrOptions?.driver ?? extraOptions?.driver,
    storageDir: clientOrOptions?.storageDir ?? extraOptions?.storageDir,
  };
}

function safeRevalidate(path: string): void {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside Next.js request context (e.g. unit/integration tests)
  }
}

function mapAuthError(err: unknown): { success: false; code: string; error: string } {
  if (err instanceof ForbiddenError) {
    return { success: false, code: 'FORBIDDEN', error: 'FORBIDDEN' };
  }
  return { success: false, code: 'UNAUTHENTICATED', error: 'UNAUTHENTICATED' };
}

function formatValidationIssues(error: z.ZodError): { error: string; fields: string[] } {
  return {
    error: error.issues[0]?.message ?? 'Validation failed',
    fields: error.issues.map((issue) => issue.path.join('.')),
  };
}

function mapBrandingError(
  err: unknown,
  fallbackMessage: string,
): { success: false; code: string; error: string; fields?: string[] } {
  if (err instanceof z.ZodError) {
    const formatted = formatValidationIssues(err);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }
  if (err instanceof PortalBrandingValidationError) {
    return { success: false, code: err.code, error: err.message };
  }
  if (err instanceof UnsupportedUploadTypeError) {
    return { success: false, code: 'UNSUPPORTED_UPLOAD_TYPE', error: err.message };
  }
  if (err instanceof QuestionnaireFileTooLargeError) {
    return { success: false, code: 'FILE_TOO_LARGE', error: err.message };
  }
  if (err instanceof MalformedUploadError) {
    return { success: false, code: 'MALFORMED_UPLOAD', error: err.message };
  }
  if (
    err instanceof QuestionnaireUploadValidationError ||
    err instanceof BrandingStorageValidationError
  ) {
    return { success: false, code: 'VALIDATION_FAILED', error: err.message };
  }

  logger.error(
    { errorClass: err instanceof Error ? err.name : 'UnknownError' },
    'Portal branding action failed unexpectedly',
  );
  return {
    success: false,
    code: 'INTERNAL_ERROR',
    error: err instanceof Error ? err.message : fallbackMessage,
  };
}

/**
 * Retrieves owner portal branding settings.
 * Strictly requires authenticated studio owner.
 */
export async function getPortalBrandingSettingsAction(
  client: DbClient = defaultDb,
): Promise<PortalBrandingActionResult<PortalBrandingSettings>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  try {
    const data = await getPortalBrandingSettings({ auth, client });
    return { success: true, data };
  } catch (err) {
    return mapBrandingError(err, 'Failed to load portal branding settings');
  }
}

/**
 * Uploads and sanitizes a raster studio portal logo (`PNG`/`JPEG`/`WebP`, `<= 2 MiB`, EXIF-stripped).
 * Rejects SVG, HTML, XML, PDF, and oversized payloads fail-closed.
 * Strictly requires authenticated studio owner.
 */
export async function uploadPortalLogoAction(
  formData: FormData,
  clientOrOptions?: DbClient | PortalBrandingActionOptions,
  extraOptions?: PortalLogoStorageOptions,
): Promise<PortalBrandingActionResult<PortalBrandingSettings>> {
  const { client, driver, storageDir } = resolveActionArgs(clientOrOptions, extraOptions);

  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  if (!(formData instanceof FormData)) {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: 'FormData payload is required',
    };
  }

  const entry = formData.get('file') ?? formData.get('logo');
  if (!entry || typeof entry === 'string' || typeof entry.arrayBuffer !== 'function') {
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: 'Logo file is required',
    };
  }

  if (typeof entry.size === 'number' && entry.size > MAX_PORTAL_LOGO_BYTES) {
    return {
      success: false,
      code: 'FILE_TOO_LARGE',
      error: `Uploaded file exceeds maximum allowed size of ${String(MAX_PORTAL_LOGO_BYTES)} bytes`,
    };
  }

  try {
    const rawBuffer = Buffer.from(await entry.arrayBuffer());
    const data = await uploadPortalLogo({ rawBuffer, driver, storageDir }, { auth, client });
    safeRevalidate('/settings/portal');
    safeRevalidate('/portal');
    return { success: true, data };
  } catch (err) {
    return mapBrandingError(err, 'Failed to upload portal logo');
  }
}

/**
 * Removes the stored studio portal logo and clears logo columns on `studio_settings`.
 * Strictly requires authenticated studio owner.
 */
export async function removePortalLogoAction(
  clientOrOptions?: DbClient | PortalBrandingActionOptions,
  extraOptions?: PortalLogoStorageOptions,
): Promise<PortalBrandingActionResult<PortalBrandingSettings>> {
  const { client, driver, storageDir } = resolveActionArgs(clientOrOptions, extraOptions);

  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  try {
    const data = await removePortalLogo({ driver, storageDir }, { auth, client });
    safeRevalidate('/settings/portal');
    safeRevalidate('/portal');
    return { success: true, data };
  } catch (err) {
    return mapBrandingError(err, 'Failed to remove portal logo');
  }
}

/**
 * Validates and persists portal branding settings (WCAG 2.2 AA accent colour, localized
 * welcome copy, magic-link default, and default expiry days).
 * Strictly requires authenticated studio owner.
 */
export async function savePortalBrandingAction(
  rawInput: unknown,
  client: DbClient = defaultDb,
): Promise<PortalBrandingActionResult<PortalBrandingSettings>> {
  let auth: AuthContext;
  try {
    auth = await requireOwner({ client });
  } catch (err) {
    return mapAuthError(err);
  }

  const parsed = savePortalBrandingSchema.safeParse(rawInput);
  if (!parsed.success) {
    const formatted = formatValidationIssues(parsed.error);
    return {
      success: false,
      code: 'VALIDATION_FAILED',
      error: formatted.error,
      fields: formatted.fields,
    };
  }

  try {
    const data = await savePortalBranding(parsed.data, { auth, client });
    safeRevalidate('/settings/portal');
    safeRevalidate('/portal');
    return { success: true, data };
  } catch (err) {
    return mapBrandingError(err, 'Failed to save portal branding settings');
  }
}
