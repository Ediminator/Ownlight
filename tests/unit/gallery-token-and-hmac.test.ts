import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  GALLERY_TOKEN_PURPOSE,
  GALLERY_ASSET_HMAC_PURPOSE,
  GALLERY_ASSET_URL_TTL_SECONDS,
  GALLERY_ASSET_VARIANTS,
  generateGalleryToken,
  hashGalleryToken,
  encryptGalleryToken,
  decryptGalleryToken,
  signGalleryAssetUrl,
  verifyGalleryAssetSignature,
} from '@/server/galleries/token';
import { VaultConfigurationError, VaultDecryptionError, VaultError } from '@/server/crypto/vault';
import { encryptPortalToken, PORTAL_TOKEN_PURPOSE } from '@/server/portal/token';

describe('TASK-0117: Gallery Token Vault & HMAC Asset URL Signer (AC-2)', () => {
  const validHexKey = '4f8c9b2d1e0a3f5c7b9a1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a';
  const originalEncryptionKey = process.env.ENCRYPTION_KEY;
  const originalAuthSecret = process.env.AUTH_SECRET;
  const originalUsePglite = process.env.USE_PGLITE;

  const sampleGalleryId = '01920000-0000-7000-8000-000000000101';
  const sampleAssetId = '01920000-0000-7000-8000-000000000201';
  const otherGalleryId = '01920000-0000-7000-8000-000000000102';
  const otherAssetId = '01920000-0000-7000-8000-000000000202';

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
    vi.unstubAllEnvs();
  });

  it('AC-2: generates 256-bit (32-byte) URL-safe base64url gallery tokens and 64-char SHA-256 hex digests', () => {
    const t1 = generateGalleryToken();
    const t2 = generateGalleryToken();

    expect(t1).toHaveLength(43);
    expect(t1).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(t1, 'base64url').byteLength).toBe(32);
    expect(t1).not.toBe(t2);

    const h1 = hashGalleryToken(t1);
    const h2 = hashGalleryToken(t1);
    expect(h1).toHaveLength(64);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).toBe(h2);
    expect(hashGalleryToken(`${t1}x`)).not.toBe(h1);
  });

  it('AC-2: encrypts and decrypts gallery tokens with purpose ownlight:gallery-token:v1 and isolates from other vault purposes', async () => {
    expect(GALLERY_TOKEN_PURPOSE).toBe('ownlight:gallery-token:v1');

    const raw = generateGalleryToken();
    const encrypted = await encryptGalleryToken(raw);
    expect(encrypted).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(encrypted).not.toContain(raw);

    const decrypted = await decryptGalleryToken(encrypted);
    expect(decrypted).toBe(raw);

    // Tampered ciphertext fails closed
    const [ver, iv, tag, ct] = encrypted.split(':');
    if (!ver || !iv || !tag || !ct) throw new Error('Unexpected vault ciphertext format');
    const tampered = `${ver}:${iv}:${tag}:AAAA${ct.slice(4)}`;
    await expect(decryptGalleryToken(tampered)).rejects.toThrow(VaultDecryptionError);

    // Cross-purpose replay (portal token ciphertext decrypted as gallery token) fails closed
    const portalCiphertext = await encryptPortalToken(raw, PORTAL_TOKEN_PURPOSE);
    await expect(decryptGalleryToken(portalCiphertext)).rejects.toThrow(VaultDecryptionError);

    // Empty plaintext rejected
    await expect(encryptGalleryToken('')).rejects.toThrow(VaultError);
  });

  it('AC-2: fails closed with VaultConfigurationError when ENCRYPTION_KEY is missing (including non-test env and when AUTH_SECRET is set)', async () => {
    delete process.env.ENCRYPTION_KEY;
    process.env.AUTH_SECRET = 'f0e1d2c3b4a5968778695a4b3c2d1e0f00112233445566778899aabbccddeeff';
    process.env.USE_PGLITE = 'true';

    await expect(encryptGalleryToken('tok-test')).rejects.toThrow(VaultConfigurationError);
    await expect(decryptGalleryToken('v1:aa:bb:cc')).rejects.toThrow(VaultConfigurationError);

    expect(() =>
      signGalleryAssetUrl({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 1,
      }),
    ).toThrow(VaultConfigurationError);

    expect(() =>
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 1,
        exp: Math.floor(Date.now() / 1000) + 60,
        sig: 'abc',
      }),
    ).toThrow(VaultConfigurationError);

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SKIP_ENV_VALIDATION', 'true');
    await expect(encryptGalleryToken('tok-prod')).rejects.toThrow(VaultConfigurationError);

    // masterKeyOverride works cleanly when process.env.ENCRYPTION_KEY is absent
    const raw = generateGalleryToken();
    const ct = await encryptGalleryToken(raw, { masterKeyOverride: validHexKey });
    expect(await decryptGalleryToken(ct, { masterKeyOverride: validHexKey })).toBe(raw);
  });

  it('AC-2: signs 15-minute HMAC-SHA256 asset URLs (ownlight:gallery-asset-hmac:v1) and verifies valid signatures across variants', () => {
    expect(GALLERY_ASSET_HMAC_PURPOSE).toBe('ownlight:gallery-asset-hmac:v1');
    expect(GALLERY_ASSET_URL_TTL_SECONDS).toBe(900);
    expect(GALLERY_ASSET_VARIANTS).toEqual([
      'thumb',
      'web',
      'preview',
      'poster',
      'video',
      'original',
    ]);

    const now = new Date('2027-01-02T12:00:00Z');
    const signedWeb = signGalleryAssetUrl({
      galleryId: sampleGalleryId,
      assetId: sampleAssetId,
      variant: 'web',
      accessVersion: 2,
      now,
    });

    const parsedWeb = new URL(signedWeb, 'http://localhost');
    expect(parsedWeb.pathname).toBe(
      `/api/public/galleries/${sampleGalleryId}/assets/${sampleAssetId}`,
    );
    expect(parsedWeb.searchParams.get('variant')).toBe('web');
    const expStr = parsedWeb.searchParams.get('exp') ?? '';
    const sigStr = parsedWeb.searchParams.get('sig') ?? '';
    expect(Number(expStr)).toBe(Math.floor(now.getTime() / 1000) + 900);
    expect(sigStr).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Valid just before expiry
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp: expStr,
        sig: sigStr,
        now: new Date(now.getTime() + 899_000),
      }),
    ).toEqual({ valid: true });

    // Video variant defaults to /videos/[assetId]
    const signedVideo = signGalleryAssetUrl({
      galleryId: sampleGalleryId,
      assetId: sampleAssetId,
      variant: 'video',
      accessVersion: 1,
      now,
    });
    const parsedVideo = new URL(signedVideo, 'http://localhost');
    expect(parsedVideo.pathname).toBe(
      `/api/public/galleries/${sampleGalleryId}/videos/${sampleAssetId}`,
    );
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'video',
        accessVersion: 1,
        exp: parsedVideo.searchParams.get('exp') ?? '',
        sig: parsedVideo.searchParams.get('sig') ?? '',
        now,
      }),
    ).toEqual({ valid: true });

    // Custom basePath preserves existing query parameters
    const signedDownload = signGalleryAssetUrl({
      galleryId: sampleGalleryId,
      assetId: sampleAssetId,
      variant: 'original',
      accessVersion: 0xffffffff,
      basePath: `/api/public/galleries/${sampleGalleryId}/download?assetId=${sampleAssetId}`,
      now,
    });
    const parsedDownload = new URL(signedDownload, 'http://localhost');
    expect(parsedDownload.pathname).toBe(`/api/public/galleries/${sampleGalleryId}/download`);
    expect(parsedDownload.searchParams.get('assetId')).toBe(sampleAssetId);
    expect(parsedDownload.searchParams.get('variant')).toBe('original');
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'original',
        accessVersion: 0xffffffff,
        exp: parsedDownload.searchParams.get('exp') ?? '',
        sig: parsedDownload.searchParams.get('sig') ?? '',
        now,
      }),
    ).toEqual({ valid: true });
  });

  it('AC-2: rejects tampered signatures, tampered exp, expired exp, mismatched accessVersion, cross-asset/gallery IDOR, and invalid params', () => {
    const now = new Date('2027-01-02T12:00:00Z');
    const signed = signGalleryAssetUrl({
      galleryId: sampleGalleryId,
      assetId: sampleAssetId,
      variant: 'web',
      accessVersion: 2,
      now,
    });
    const parsed = new URL(signed, 'http://localhost');
    const exp = parsed.searchParams.get('exp') ?? '';
    const sig = parsed.searchParams.get('sig') ?? '';

    // Tampered signature
    const flippedChar = sig.startsWith('A') ? 'B' : 'A';
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp,
        sig: `${flippedChar}${sig.slice(1)}`,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_signature' });

    // Tampered exp
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp: String(Number(exp) + 100),
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_signature' });

    // Expired exp (at exact exp boundary or past)
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp,
        sig,
        now: new Date(now.getTime() + 900_000),
      }),
    ).toEqual({ valid: false, reason: 'expired' });

    // Mismatched accessVersion (e.g. password rotated from 2 -> 3)
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 3,
        exp,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_signature' });

    // Mismatched assetId (cross-asset replay)
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: otherAssetId,
        variant: 'web',
        accessVersion: 2,
        exp,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_signature' });

    // Mismatched galleryId (cross-gallery IDOR)
    expect(
      verifyGalleryAssetSignature({
        galleryId: otherGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_signature' });

    // Mismatched variant (web sig replayed for original)
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'original',
        accessVersion: 2,
        exp,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_signature' });

    // Invalid params
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 0,
        exp,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_params' });

    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 'not-a-number',
        exp,
        sig,
        now,
      } as unknown as Parameters<typeof verifyGalleryAssetSignature>[0]),
    ).toEqual({ valid: false, reason: 'invalid_params' });

    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 0x1_0000_0000,
        exp,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_params' });

    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp: 'not-a-number',
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_params' });

    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'bad-variant' as 'web',
        accessVersion: 2,
        exp,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_params' });

    // Numeric exp, non-safe exp, and invalid sig format
    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp: Number(exp),
        sig,
        now,
      }),
    ).toEqual({ valid: true });

    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp: -5,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_params' });

    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp: null as unknown as string,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_params' });

    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp,
        sig: 'short-sig',
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_signature' });

    // I1-S01 regression: invalid / colon-containing galleryId & assetId rejected
    expect(
      verifyGalleryAssetSignature({
        galleryId: `${sampleGalleryId}:injected`,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 2,
        exp,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_params' });

    expect(
      verifyGalleryAssetSignature({
        galleryId: sampleGalleryId,
        assetId: 'not-a-uuid:bad',
        variant: 'web',
        accessVersion: 2,
        exp,
        sig,
        now,
      }),
    ).toEqual({ valid: false, reason: 'invalid_params' });

    // signGalleryAssetUrl input validation errors (I1-CI01 & I1-S01)
    expect(() =>
      signGalleryAssetUrl({
        galleryId: '',
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 1,
      }),
    ).toThrow(VaultError);
    expect(() =>
      signGalleryAssetUrl({
        galleryId: 'not-a-uuid:evil',
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 1,
      }),
    ).toThrow(VaultError);
    expect(() =>
      signGalleryAssetUrl({
        galleryId: sampleGalleryId,
        assetId: 'bad:asset',
        variant: 'web',
        accessVersion: 1,
      }),
    ).toThrow(VaultError);
    expect(() =>
      signGalleryAssetUrl({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'bad' as 'web',
        accessVersion: 1,
      }),
    ).toThrow(VaultError);
    expect(() =>
      signGalleryAssetUrl({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 0,
      }),
    ).toThrow(VaultError);
    expect(() =>
      signGalleryAssetUrl({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 0x1_0000_0000,
      }),
    ).toThrow(VaultError);
    expect(() =>
      signGalleryAssetUrl({
        galleryId: sampleGalleryId,
        assetId: sampleAssetId,
        variant: 'web',
        accessVersion: 1,
        ttlSeconds: 3601,
      }),
    ).toThrow(VaultError);
  });
});
