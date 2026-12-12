import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import {
  encryptSecret,
  decryptSecret,
  VaultConfigurationError,
  parseMasterKey,
} from '@/server/crypto/vault';
import { env } from '@/env';

const CONTRACT_OUTBOX_TOKEN_PURPOSE = 'ownlight:contract-outbox-token:v1';

let ephemeralTestKeyHex: string | null = null;

/**
 * Resets the ephemeral test encryption key (for unit test isolation only).
 */
export function resetEphemeralTestOutboxKeyForTests(): void {
  ephemeralTestKeyHex = null;
}

/**
 * Generates a 256-bit (32-byte) cryptographically secure URL-safe base64 token (43 chars).
 */
export function generateContractToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Computes deterministic lowercase hex SHA-256 hash of a raw contract signing token.
 */
export function hashContractToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function resolveOutboxMasterKey(nodeEnvOverride?: string): string {
  const activeEnv = nodeEnvOverride ?? process.env.NODE_ENV;

  const envEncryptionKey = process.env.ENCRYPTION_KEY?.trim();
  if (envEncryptionKey) {
    // Validate format via parseMasterKey or derive 32-byte hex if formatted differently
    try {
      parseMasterKey(envEncryptionKey);
      return envEncryptionKey;
    } catch {
      return createHash('sha256').update(envEncryptionKey).digest('hex');
    }
  }

  const envAuthSecret = process.env.AUTH_SECRET?.trim();
  if (envAuthSecret) {
    return createHash('sha256').update(envAuthSecret).digest('hex');
  }

  if (activeEnv !== 'test') {
    try {
      const prodEncKey = env.ENCRYPTION_KEY?.trim();
      if (prodEncKey) {
        return prodEncKey;
      }
      const prodAuthSecret = env.AUTH_SECRET.trim();
      if (prodAuthSecret) {
        return createHash('sha256').update(prodAuthSecret).digest('hex');
      }
    } catch {
      // Fall through to VaultConfigurationError when environment variables are missing
    }
    throw new VaultConfigurationError(
      'ENCRYPTION_KEY or AUTH_SECRET is required to encrypt contract outbox tokens.',
    );
  }

  ephemeralTestKeyHex ??= randomBytes(32).toString('hex');
  return ephemeralTestKeyHex;
}

/**
 * Encrypts a raw contract signing token using AES-256-GCM so email_outbox never stores raw secrets.
 */
export async function encryptContractOutboxToken(
  rawToken: string,
  options?: { nodeEnvOverride?: string },
): Promise<string> {
  const masterKey = resolveOutboxMasterKey(options?.nodeEnvOverride);
  return await encryptSecret(rawToken, CONTRACT_OUTBOX_TOKEN_PURPOSE, masterKey);
}

/**
 * Decrypts an AES-256-GCM encrypted contract signing token from email_outbox.
 */
export async function decryptContractOutboxToken(
  ciphertext: string,
  options?: { nodeEnvOverride?: string },
): Promise<string> {
  const masterKey = resolveOutboxMasterKey(options?.nodeEnvOverride);
  return await decryptSecret(ciphertext, CONTRACT_OUTBOX_TOKEN_PURPOSE, masterKey);
}
