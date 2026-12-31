import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import {
  encryptSecret,
  decryptSecret,
  VaultError,
  VaultConfigurationError,
  parseMasterKey,
} from '@/server/crypto/vault';
import { env } from '@/env';

export const PORTAL_TOKEN_PURPOSE = 'ownlight:portal-token:v1' as const;
export const PORTAL_MAGIC_LINK_PURPOSE = 'ownlight:portal-magic-link:v1' as const;
export const UNSUBSCRIBE_TOKEN_PURPOSE = 'ownlight:unsubscribe-token:v1' as const;

export const PORTAL_TOKEN_PURPOSES = [
  PORTAL_TOKEN_PURPOSE,
  PORTAL_MAGIC_LINK_PURPOSE,
  UNSUBSCRIBE_TOKEN_PURPOSE,
] as const;

export type PortalTokenPurpose = (typeof PORTAL_TOKEN_PURPOSES)[number];

const PORTAL_TOKEN_PURPOSE_SET = new Set<string>(PORTAL_TOKEN_PURPOSES);

/**
 * Generates a 256-bit (32-byte) cryptographically secure URL-safe base64 token (43 chars).
 */
export function generatePortalToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Computes deterministic lowercase hex SHA-256 hash of a raw portal/magic-link/unsubscribe token.
 */
export function hashPortalToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function assertValidPurpose(purpose: PortalTokenPurpose): void {
  if (typeof purpose !== 'string' || !PORTAL_TOKEN_PURPOSE_SET.has(purpose)) {
    throw new VaultError('Unsupported portal token vault purpose.');
  }
}

/**
 * Resolves ENCRYPTION_KEY strictly for portal token encryption/decryption.
 * Never falls back to AUTH_SECRET or ephemeral test keys so missing ENCRYPTION_KEY
 * always fails closed with VaultConfigurationError (AC-2).
 */
export function resolvePortalMasterKey(masterKeyOverride?: string): string {
  let rawKey = '';
  if (masterKeyOverride !== undefined) {
    rawKey = masterKeyOverride;
  } else if (process.env.ENCRYPTION_KEY !== undefined) {
    rawKey = process.env.ENCRYPTION_KEY;
  } else if (process.env.NODE_ENV !== 'test') {
    try {
      rawKey = env.ENCRYPTION_KEY ?? '';
    } catch {
      rawKey = '';
    }
  }

  // Validate format & presence up-front so missing/invalid ENCRYPTION_KEY throws VaultConfigurationError
  parseMasterKey(rawKey);
  return rawKey;
}

/**
 * Encrypts a raw token using AES-256-GCM with an HKDF subkey scoped to the specific portal purpose.
 */
export async function encryptPortalToken(
  rawToken: string,
  purpose: PortalTokenPurpose = PORTAL_TOKEN_PURPOSE,
  options?: { masterKeyOverride?: string },
): Promise<string> {
  assertValidPurpose(purpose);
  if (typeof rawToken !== 'string' || rawToken.length === 0) {
    throw new VaultError('Token plaintext must be a non-empty string.');
  }
  const masterKey = resolvePortalMasterKey(options?.masterKeyOverride);
  return await encryptSecret(rawToken, purpose, masterKey);
}

/**
 * Decrypts an AES-256-GCM encrypted token for the given portal purpose.
 * Cross-purpose ciphertext replay fails closed with VaultDecryptionError.
 */
export async function decryptPortalToken(
  ciphertext: string,
  purpose: PortalTokenPurpose = PORTAL_TOKEN_PURPOSE,
  options?: { masterKeyOverride?: string },
): Promise<string> {
  assertValidPurpose(purpose);
  const masterKey = resolvePortalMasterKey(options?.masterKeyOverride);
  return await decryptSecret(ciphertext, purpose, masterKey);
}

export { VaultConfigurationError };
