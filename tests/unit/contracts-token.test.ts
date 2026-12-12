import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  generateContractToken,
  hashContractToken,
  encryptContractOutboxToken,
  decryptContractOutboxToken,
  resetEphemeralTestOutboxKeyForTests,
} from '@/server/contracts/token';
import { VaultConfigurationError, VaultDecryptionError } from '@/server/crypto/vault';

describe('TASK-0068: Contract Token Generation, Hashing & Outbox Encryption (AC-1, AC-3, AC-4)', () => {
  const originalEncryptionKey = process.env.ENCRYPTION_KEY;
  const originalAuthSecret = process.env.AUTH_SECRET;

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
    resetEphemeralTestOutboxKeyForTests();
  });

  it('AC-1: generates 32-byte (256-bit) cryptographically secure URL-safe base64 tokens', () => {
    const token = generateContractToken();

    // 32 bytes in base64url is 43 characters without padding
    expect(token).toHaveLength(43);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('AC-1: computes deterministic 64-character lowercase hex SHA-256 hash', () => {
    const rawToken = generateContractToken();
    const h1 = hashContractToken(rawToken);
    const h2 = hashContractToken(rawToken);

    expect(h1).toHaveLength(64);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).toBe(h2);
  });

  it('AC-1: guarantees collision resistance across 1,000 generated tokens and hashes', () => {
    const tokens = new Set<string>();
    const hashes = new Set<string>();

    for (let i = 0; i < 1000; i++) {
      const token = generateContractToken();
      const hash = hashContractToken(token);
      expect(tokens.has(token)).toBe(false);
      expect(hashes.has(hash)).toBe(false);
      tokens.add(token);
      hashes.add(hash);
    }

    expect(tokens.size).toBe(1000);
    expect(hashes.size).toBe(1000);
  });

  it('AC-3: revoking a token produces a distinct token whose hash does not match the previous token', () => {
    const oldToken = generateContractToken();
    const oldHash = hashContractToken(oldToken);

    const newToken = generateContractToken();
    const newHash = hashContractToken(newToken);

    expect(newToken).not.toBe(oldToken);
    expect(newHash).not.toBe(oldHash);
    expect(hashContractToken(oldToken)).not.toBe(newHash);
  });

  it('AC-4: encrypts and decrypts contract signing token for outbox without exposing raw secret', async () => {
    process.env.ENCRYPTION_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';
    const rawToken = generateContractToken();

    const encrypted = await encryptContractOutboxToken(rawToken);
    expect(encrypted).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(encrypted).not.toContain(rawToken);

    const decrypted = await decryptContractOutboxToken(encrypted);
    expect(decrypted).toBe(rawToken);
  });

  it('AC-4: supports AUTH_SECRET fallback when ENCRYPTION_KEY is unset and rejects tampered ciphertext', async () => {
    delete process.env.ENCRYPTION_KEY;
    process.env.AUTH_SECRET = 'f0e1d2c3b4a5968778695a4b3c2d1e0f00112233445566778899aabbccddeeff';

    const rawToken = generateContractToken();
    const encrypted = await encryptContractOutboxToken(rawToken);
    expect(await decryptContractOutboxToken(encrypted)).toBe(rawToken);

    // Tamper ciphertext segment
    const parts = encrypted.split(':');
    const tampered = `${parts[0] ?? ''}:${parts[1] ?? ''}:${parts[2] ?? ''}:AAAA${(parts[3] ?? '').slice(4)}`;
    await expect(decryptContractOutboxToken(tampered)).rejects.toThrow(VaultDecryptionError);
  });

  it('AC-4: uses ephemeral test key when both ENCRYPTION_KEY and AUTH_SECRET are unset in test env', async () => {
    delete process.env.ENCRYPTION_KEY;
    delete process.env.AUTH_SECRET;

    const rawToken = generateContractToken();
    const encrypted = await encryptContractOutboxToken(rawToken);
    expect(encrypted).not.toContain(rawToken);
    expect(await decryptContractOutboxToken(encrypted)).toBe(rawToken);
  });

  it('AC-4: supports non-hex ENCRYPTION_KEY passphrase via SHA-256 key derivation', async () => {
    process.env.ENCRYPTION_KEY = 'custom-studio-passphrase-at-least-32-chars';
    const rawToken = generateContractToken();
    const encrypted = await encryptContractOutboxToken(rawToken);
    expect(await decryptContractOutboxToken(encrypted)).toBe(rawToken);
  });

  it('AC-4: fails closed in non-test environment if neither ENCRYPTION_KEY nor AUTH_SECRET is configured', async () => {
    delete process.env.ENCRYPTION_KEY;
    delete process.env.AUTH_SECRET;

    await expect(
      encryptContractOutboxToken('tok-abc', { nodeEnvOverride: 'production' }),
    ).rejects.toThrow(VaultConfigurationError);
  });
});
