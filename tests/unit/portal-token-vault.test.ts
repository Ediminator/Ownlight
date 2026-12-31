import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  PORTAL_TOKEN_PURPOSE,
  PORTAL_MAGIC_LINK_PURPOSE,
  UNSUBSCRIBE_TOKEN_PURPOSE,
  PORTAL_TOKEN_PURPOSES,
  generatePortalToken,
  hashPortalToken,
  encryptPortalToken,
  decryptPortalToken,
} from '@/server/portal/token';
import { VaultConfigurationError, VaultDecryptionError, VaultError } from '@/server/crypto/vault';

describe('TASK-0106: Portal Token Generation, Hashing & AES-256-GCM Vault (AC-2)', () => {
  const validHexKey = '4f8c9b2d1e0a3f5c7b9a1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a';
  const originalEncryptionKey = process.env.ENCRYPTION_KEY;
  const originalAuthSecret = process.env.AUTH_SECRET;
  const originalUsePglite = process.env.USE_PGLITE;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = validHexKey;
  });

  afterEach(() => {
    if (originalEncryptionKey !== undefined) {
      process.env.ENCRYPTION_KEY = originalEncryptionKey;
    } else {
      delete process.env.ENCRYPTION_KEY;
    }
    if (originalAuthSecret !== undefined) {
      process.env.AUTH_SECRET = originalAuthSecret;
    } else {
      delete process.env.AUTH_SECRET;
    }
    if (originalUsePglite !== undefined) {
      process.env.USE_PGLITE = originalUsePglite;
    } else {
      delete process.env.USE_PGLITE;
    }
  });

  it('AC-2: generates 256-bit (32-byte) URL-safe base64url tokens', () => {
    const token = generatePortalToken();
    expect(token).toHaveLength(43);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, 'base64url').byteLength).toBe(32);
  });

  it('AC-2: computes deterministic 64-character lowercase hex SHA-256 hash', () => {
    const raw = generatePortalToken();
    const h1 = hashPortalToken(raw);
    const h2 = hashPortalToken(raw);

    expect(h1).toHaveLength(64);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).toBe(h2);
    expect(hashPortalToken(raw + 'x')).not.toBe(h1);
  });

  it('AC-2: encrypts and decrypts roundtrip across all three portal vault purposes without exposing raw token', async () => {
    expect(PORTAL_TOKEN_PURPOSES).toEqual([
      'ownlight:portal-token:v1',
      'ownlight:portal-magic-link:v1',
      'ownlight:unsubscribe-token:v1',
    ]);

    for (const purpose of PORTAL_TOKEN_PURPOSES) {
      const raw = generatePortalToken();
      const encrypted = await encryptPortalToken(raw, purpose);
      expect(encrypted).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
      expect(encrypted).not.toContain(raw);

      const decrypted = await decryptPortalToken(encrypted, purpose);
      expect(decrypted).toBe(raw);
    }
  });

  it('AC-2: enforces cross-purpose isolation and fails closed with VaultDecryptionError', async () => {
    const raw = generatePortalToken();
    const portalCiphertext = await encryptPortalToken(raw, PORTAL_TOKEN_PURPOSE);
    const magicCiphertext = await encryptPortalToken(raw, PORTAL_MAGIC_LINK_PURPOSE);
    const unsubCiphertext = await encryptPortalToken(raw, UNSUBSCRIBE_TOKEN_PURPOSE);

    await expect(decryptPortalToken(portalCiphertext, PORTAL_MAGIC_LINK_PURPOSE)).rejects.toThrow(
      VaultDecryptionError,
    );
    await expect(decryptPortalToken(portalCiphertext, UNSUBSCRIBE_TOKEN_PURPOSE)).rejects.toThrow(
      VaultDecryptionError,
    );
    await expect(decryptPortalToken(magicCiphertext, PORTAL_TOKEN_PURPOSE)).rejects.toThrow(
      VaultDecryptionError,
    );
    await expect(decryptPortalToken(unsubCiphertext, PORTAL_TOKEN_PURPOSE)).rejects.toThrow(
      VaultDecryptionError,
    );
  });

  it('AC-2: fails closed with VaultConfigurationError when ENCRYPTION_KEY is missing (even if AUTH_SECRET or USE_PGLITE=true is set)', async () => {
    delete process.env.ENCRYPTION_KEY;
    process.env.AUTH_SECRET = 'f0e1d2c3b4a5968778695a4b3c2d1e0f00112233445566778899aabbccddeeff';
    process.env.USE_PGLITE = 'true';

    await expect(encryptPortalToken('tok-test', PORTAL_TOKEN_PURPOSE)).rejects.toThrow(
      VaultConfigurationError,
    );
    await expect(decryptPortalToken('v1:aa:bb:cc', PORTAL_TOKEN_PURPOSE)).rejects.toThrow(
      VaultConfigurationError,
    );
  });

  it('AC-2: rejects invalid purpose strings, empty plaintext, and supports masterKeyOverride and production env path', async () => {
    await expect(
      encryptPortalToken('tok-test', 'ownlight:wrong:v1' as typeof PORTAL_TOKEN_PURPOSE),
    ).rejects.toThrow(VaultError);
    await expect(
      decryptPortalToken('v1:aa:bb:cc', 'ownlight:wrong:v1' as typeof PORTAL_TOKEN_PURPOSE),
    ).rejects.toThrow(VaultError);
    await expect(encryptPortalToken('', PORTAL_TOKEN_PURPOSE)).rejects.toThrow(VaultError);

    // masterKeyOverride works even when process.env.ENCRYPTION_KEY is deleted
    delete process.env.ENCRYPTION_KEY;
    const raw = generatePortalToken();
    const ct = await encryptPortalToken(raw, PORTAL_TOKEN_PURPOSE, {
      masterKeyOverride: validHexKey,
    });
    expect(
      await decryptPortalToken(ct, PORTAL_TOKEN_PURPOSE, { masterKeyOverride: validHexKey }),
    ).toBe(raw);

    // Non-test NODE_ENV fails closed with VaultConfigurationError when ENCRYPTION_KEY is absent
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SKIP_ENV_VALIDATION', 'true');
    try {
      await expect(encryptPortalToken(raw, PORTAL_TOKEN_PURPOSE)).rejects.toThrow(
        VaultConfigurationError,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
