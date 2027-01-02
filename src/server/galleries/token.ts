import 'server-only';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  encryptSecret,
  decryptSecret,
  deriveVaultSubkey,
  parseMasterKey,
  VaultError,
  VaultConfigurationError,
} from '@/server/crypto/vault';
import { env } from '@/env';

export const GALLERY_TOKEN_PURPOSE = 'ownlight:gallery-token:v1' as const;
export const GALLERY_ASSET_HMAC_PURPOSE = 'ownlight:gallery-asset-hmac:v1' as const;
export const GALLERY_ASSET_URL_TTL_SECONDS = 15 * 60;

export const GALLERY_ASSET_VARIANTS = [
  'thumb',
  'web',
  'preview',
  'poster',
  'video',
  'original',
] as const;
export type GalleryAssetVariant = (typeof GALLERY_ASSET_VARIANTS)[number];

const GALLERY_ASSET_VARIANT_SET = new Set<string>(GALLERY_ASSET_VARIANTS);
const BASE64URL_SHA256_SIG_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ACCESS_VERSION = 0xffffffff;

export interface SignGalleryAssetUrlInput {
  galleryId: string;
  assetId: string;
  variant: GalleryAssetVariant;
  /** Monotonic integer revision (`1..0xffffffff`) from `galleries.password_version`. */
  accessVersion: number;
  ttlSeconds?: number;
  now?: Date;
  basePath?: string;
  masterKeyOverride?: string;
}

export interface VerifyGalleryAssetSignatureInput {
  galleryId: string;
  assetId: string;
  variant: GalleryAssetVariant;
  /** Monotonic integer revision (`1..0xffffffff`) from `galleries.password_version`. */
  accessVersion: number;
  exp: number | string;
  sig: string;
  now?: Date;
  masterKeyOverride?: string;
}

export type GalleryAssetSignatureVerifyResult =
  { valid: true } | { valid: false; reason: 'invalid_params' | 'invalid_signature' | 'expired' };

/**
 * Generates a 256-bit (32-byte) cryptographically secure URL-safe base64 token (43 chars).
 */
export function generateGalleryToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Computes deterministic lowercase hex SHA-256 hash of a raw gallery share/session token.
 */
export function hashGalleryToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

/**
 * Resolves ENCRYPTION_KEY strictly for gallery token vault & HMAC signing.
 * Never falls back to AUTH_SECRET or ephemeral test keys so missing/invalid
 * ENCRYPTION_KEY always fails closed with VaultConfigurationError.
 */
export function resolveGalleryMasterKey(masterKeyOverride?: string): string {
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

  parseMasterKey(rawKey);
  return rawKey;
}

/**
 * Encrypts a raw gallery share token using AES-256-GCM with an HKDF subkey
 * scoped strictly to `ownlight:gallery-token:v1`.
 */
export async function encryptGalleryToken(
  rawToken: string,
  options?: { masterKeyOverride?: string },
): Promise<string> {
  if (typeof rawToken !== 'string' || rawToken.length === 0) {
    throw new VaultError('Token plaintext must be a non-empty string.');
  }
  const masterKey = resolveGalleryMasterKey(options?.masterKeyOverride);
  return await encryptSecret(rawToken, GALLERY_TOKEN_PURPOSE, masterKey);
}

/**
 * Decrypts an AES-256-GCM encrypted gallery share token (`ownlight:gallery-token:v1`).
 * Cross-purpose ciphertext replay fails closed with VaultDecryptionError.
 */
export async function decryptGalleryToken(
  ciphertext: string,
  options?: { masterKeyOverride?: string },
): Promise<string> {
  const masterKey = resolveGalleryMasterKey(options?.masterKeyOverride);
  return await decryptSecret(ciphertext, GALLERY_TOKEN_PURPOSE, masterKey);
}

function isValidAccessVersion(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_ACCESS_VERSION
  );
}

function buildAssetSignaturePayload(
  galleryId: string,
  assetId: string,
  variant: GalleryAssetVariant,
  accessVersion: number,
  exp: number,
): string {
  return `v1:${galleryId}:${assetId}:${variant}:${String(accessVersion)}:${String(exp)}`;
}

function computeAssetSignature(
  subkey: Buffer,
  galleryId: string,
  assetId: string,
  variant: GalleryAssetVariant,
  accessVersion: number,
  exp: number,
): string {
  const payload = buildAssetSignaturePayload(galleryId, assetId, variant, accessVersion, exp);
  const revBytes = new Uint8Array(4);
  new DataView(revBytes.buffer).setUint32(0, accessVersion, false);
  return createHmac('sha256', subkey).update(payload).update(revBytes).digest('base64url');
}

function deriveAssetHmacSubkey(masterKeyOverride?: string): Buffer {
  const rawKey = resolveGalleryMasterKey(masterKeyOverride);
  const masterKeyBuf = parseMasterKey(rawKey);
  return deriveVaultSubkey(masterKeyBuf, GALLERY_ASSET_HMAC_PURPOSE);
}

/**
 * Issues a short-lived (default 15-minute) HMAC-SHA256 signed same-origin URL
 * bound to `(galleryId, assetId, variant, accessVersion, exp)` so master
 * gallery/portal tokens never appear in `<img>`/`<video>` requests.
 */
export function signGalleryAssetUrl(input: SignGalleryAssetUrlInput): string {
  const subkey = deriveAssetHmacSubkey(input.masterKeyOverride);

  if (
    typeof input.galleryId !== 'string' ||
    !UUID_PATTERN.test(input.galleryId) ||
    typeof input.assetId !== 'string' ||
    !UUID_PATTERN.test(input.assetId)
  ) {
    throw new VaultError('galleryId and assetId must be valid UUIDs to sign asset URLs.');
  }
  if (!GALLERY_ASSET_VARIANT_SET.has(input.variant)) {
    throw new VaultError('Unsupported gallery asset variant.');
  }
  if (!isValidAccessVersion(input.accessVersion)) {
    throw new VaultError('accessVersion must be an integer between 1 and 4294967295.');
  }

  const ttlSeconds = input.ttlSeconds ?? GALLERY_ASSET_URL_TTL_SECONDS;
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 3600) {
    throw new VaultError('ttlSeconds must be an integer between 1 and 3600.');
  }

  const nowMs = (input.now ?? new Date()).getTime();
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const sig = computeAssetSignature(
    subkey,
    input.galleryId,
    input.assetId,
    input.variant,
    input.accessVersion,
    exp,
  );

  const defaultPath =
    input.variant === 'video'
      ? `/api/public/galleries/${encodeURIComponent(input.galleryId)}/videos/${encodeURIComponent(input.assetId)}`
      : `/api/public/galleries/${encodeURIComponent(input.galleryId)}/assets/${encodeURIComponent(input.assetId)}`;

  const url = new URL(input.basePath ?? defaultPath, 'http://localhost');
  url.searchParams.set('variant', input.variant);
  url.searchParams.set('exp', String(exp));
  url.searchParams.set('sig', sig);

  return `${url.pathname}${url.search}`;
}

/**
 * Verifies an HMAC-SHA256 asset URL signature using constant-time comparison
 * and enforces expiration + `accessVersion` + `(galleryId, assetId, variant)` binding.
 * Fails closed with `VaultConfigurationError` if `ENCRYPTION_KEY` is missing.
 */
export function verifyGalleryAssetSignature(
  input: VerifyGalleryAssetSignatureInput,
): GalleryAssetSignatureVerifyResult {
  const subkey = deriveAssetHmacSubkey(input.masterKeyOverride);

  if (
    typeof input.galleryId !== 'string' ||
    !UUID_PATTERN.test(input.galleryId) ||
    typeof input.assetId !== 'string' ||
    !UUID_PATTERN.test(input.assetId) ||
    typeof input.variant !== 'string' ||
    !GALLERY_ASSET_VARIANT_SET.has(input.variant) ||
    !isValidAccessVersion(input.accessVersion) ||
    typeof input.sig !== 'string'
  ) {
    return { valid: false, reason: 'invalid_params' };
  }

  let expNum: number;
  if (typeof input.exp === 'number') {
    if (!Number.isSafeInteger(input.exp) || input.exp <= 0) {
      return { valid: false, reason: 'invalid_params' };
    }
    expNum = input.exp;
  } else if (typeof input.exp === 'string') {
    if (!POSITIVE_INT_PATTERN.test(input.exp)) {
      return { valid: false, reason: 'invalid_params' };
    }
    expNum = Number(input.exp);
    if (!Number.isSafeInteger(expNum) || expNum <= 0) {
      return { valid: false, reason: 'invalid_params' };
    }
  } else {
    return { valid: false, reason: 'invalid_params' };
  }

  if (!BASE64URL_SHA256_SIG_PATTERN.test(input.sig)) {
    return { valid: false, reason: 'invalid_signature' };
  }

  const expectedSig = computeAssetSignature(
    subkey,
    input.galleryId,
    input.assetId,
    input.variant,
    input.accessVersion,
    expNum,
  );

  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  const providedBuf = Buffer.from(input.sig, 'utf8');
  if (
    expectedBuf.byteLength !== providedBuf.byteLength ||
    !timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return { valid: false, reason: 'invalid_signature' };
  }

  const nowSec = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (nowSec >= expNum) {
    return { valid: false, reason: 'expired' };
  }

  return { valid: true };
}

export { VaultConfigurationError };
