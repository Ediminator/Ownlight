import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EnvValidationError, env, resetEnvCache, validateServerEnv } from '@/env';

describe('TASK-0118 AC-3: Storage Driver & Gallery Env Validation + Compose Parity', () => {
  const originalEnv = { ...process.env };

  const baseValidEnv = {
    NODE_ENV: 'test',
    PORT: '3000',
    AUTH_URL: 'http://localhost:3000',
    AUTH_SECRET: '4f8c9b2d1e0a3f5c7b9a1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a',
    DATABASE_URL: 'postgres://ownlight_app:password@127.0.0.1:5432/ownlight_dev',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: '1025',
    SMTP_FROM: 'noreply@example.com',
    STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
    STORAGE_PORT: '9000',
    STORAGE_REGION: 'us-east-1',
    STORAGE_ACCESS_KEY: 'valid_access_key_123',
    STORAGE_SECRET_KEY: '8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b',
    STORAGE_BUCKET_UPLOADS: 'ownlight-uploads',
    STORAGE_USE_SSL: 'false',
  };

  beforeEach(() => {
    resetEnvCache();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
  });

  it('AC-3: resolves defaults for STORAGE_DRIVER, STORAGE_LOCAL_DIR, GALLERY_MAX_IMAGE_BYTES, and GALLERY_MAX_VIDEO_BYTES', () => {
    const parsed = validateServerEnv(baseValidEnv);

    expect(parsed.STORAGE_DRIVER).toBe('local');
    expect(parsed.STORAGE_LOCAL_DIR).toBe('.storage');
    expect(parsed.GALLERY_MAX_IMAGE_BYTES).toBe(104_857_600);
    expect(parsed.GALLERY_MAX_VIDEO_BYTES).toBe(2_147_483_648);
  });

  it('AC-3: accepts valid overrides and trims STORAGE_LOCAL_DIR', () => {
    const parsed = validateServerEnv({
      ...baseValidEnv,
      STORAGE_DRIVER: 's3',
      STORAGE_LOCAL_DIR: '  /var/data/ownlight-storage  ',
      GALLERY_MAX_IMAGE_BYTES: '524288000',
      GALLERY_MAX_VIDEO_BYTES: '10737418240',
    });

    expect(parsed.STORAGE_DRIVER).toBe('s3');
    expect(parsed.STORAGE_LOCAL_DIR).toBe('/var/data/ownlight-storage');
    expect(parsed.GALLERY_MAX_IMAGE_BYTES).toBe(524_288_000);
    expect(parsed.GALLERY_MAX_VIDEO_BYTES).toBe(10_737_418_240);
  });

  it('AC-3: throws EnvValidationError for invalid STORAGE_DRIVER, empty STORAGE_LOCAL_DIR, or out-of-range byte limits', () => {
    expect(() =>
      validateServerEnv({
        ...baseValidEnv,
        STORAGE_DRIVER: 'gcs',
      }),
    ).toThrow(EnvValidationError);

    expect(() =>
      validateServerEnv({
        ...baseValidEnv,
        STORAGE_LOCAL_DIR: '   ',
      }),
    ).toThrow(EnvValidationError);

    // Below 1 MiB (1_048_576)
    expect(() =>
      validateServerEnv({
        ...baseValidEnv,
        GALLERY_MAX_IMAGE_BYTES: '1048575',
      }),
    ).toThrow(EnvValidationError);

    // Above 500 MiB (524_288_000)
    expect(() =>
      validateServerEnv({
        ...baseValidEnv,
        GALLERY_MAX_IMAGE_BYTES: '524288001',
      }),
    ).toThrow(EnvValidationError);

    // Non-integer
    expect(() =>
      validateServerEnv({
        ...baseValidEnv,
        GALLERY_MAX_IMAGE_BYTES: '1048576.5',
      }),
    ).toThrow(EnvValidationError);

    // Below 1 MiB
    expect(() =>
      validateServerEnv({
        ...baseValidEnv,
        GALLERY_MAX_VIDEO_BYTES: '1000',
      }),
    ).toThrow(EnvValidationError);

    // Above 10 GiB (10_737_418_240)
    expect(() =>
      validateServerEnv({
        ...baseValidEnv,
        GALLERY_MAX_VIDEO_BYTES: '10737418241',
      }),
    ).toThrow(EnvValidationError);
  });

  it('AC-3: SKIP_ENV_VALIDATION=true env proxy resolves safe defaults and validates numeric bounds', () => {
    process.env.SKIP_ENV_VALIDATION = 'true';
    delete process.env.STORAGE_DRIVER;
    delete process.env.STORAGE_LOCAL_DIR;
    delete process.env.GALLERY_MAX_IMAGE_BYTES;
    delete process.env.GALLERY_MAX_VIDEO_BYTES;

    expect(env.STORAGE_DRIVER).toBe('local');
    expect(env.STORAGE_LOCAL_DIR).toBe('.storage');
    expect(env.GALLERY_MAX_IMAGE_BYTES).toBe(104_857_600);
    expect(env.GALLERY_MAX_VIDEO_BYTES).toBe(2_147_483_648);

    process.env.STORAGE_DRIVER = 's3';
    process.env.STORAGE_LOCAL_DIR = ' /app/.storage ';
    process.env.GALLERY_MAX_IMAGE_BYTES = '2097152';
    process.env.GALLERY_MAX_VIDEO_BYTES = '4194304';

    expect(env.STORAGE_DRIVER).toBe('s3');
    expect(env.STORAGE_LOCAL_DIR).toBe('/app/.storage');
    expect(env.GALLERY_MAX_IMAGE_BYTES).toBe(2_097_152);
    expect(env.GALLERY_MAX_VIDEO_BYTES).toBe(4_194_304);

    // Out-of-range numeric values under SKIP_ENV_VALIDATION fall back to safe defaults
    process.env.GALLERY_MAX_IMAGE_BYTES = '9999999999';
    process.env.GALLERY_MAX_VIDEO_BYTES = '123';
    expect(env.GALLERY_MAX_IMAGE_BYTES).toBe(104_857_600);
    expect(env.GALLERY_MAX_VIDEO_BYTES).toBe(2_147_483_648);
  });

  it('AC-3: .env.example and compose.synology.yml document STORAGE_DRIVER parity', async () => {
    const rootDir = path.resolve(import.meta.dirname, '../..');
    const envExample = await fs.readFile(path.resolve(rootDir, '.env.example'), 'utf8');
    const compose = await fs.readFile(path.resolve(rootDir, 'compose.synology.yml'), 'utf8');

    expect(envExample).toContain('STORAGE_DRIVER=');
    expect(envExample).toContain('STORAGE_LOCAL_DIR=');
    expect(envExample).toContain('GALLERY_MAX_IMAGE_BYTES=');
    expect(envExample).toContain('GALLERY_MAX_VIDEO_BYTES=');

    const driverOccurrences =
      compose.match(/STORAGE_DRIVER:\s*'\$\{STORAGE_DRIVER:-local\}'/g) ?? [];
    expect(driverOccurrences.length).toBeGreaterThanOrEqual(2);
  });
});
