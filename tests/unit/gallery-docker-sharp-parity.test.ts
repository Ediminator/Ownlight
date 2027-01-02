import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EnvValidationError, env, resetEnvCache, validateServerEnv } from '@/env';

describe('TASK-0119 AC-4: sharp Exact Pin, Next Config, Dockerfile Alpine Parity & GALLERY_ENABLE_FFMPEG', () => {
  const originalEnv = { ...process.env };
  const rootDir = path.resolve(import.meta.dirname, '../..');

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

  it('AC-4: exact-pins sharp in package.json and includes Alpine musl + Linux + Windows binaries in pnpm-lock.yaml', async () => {
    const pkgRaw = await fs.readFile(path.resolve(rootDir, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies?.sharp).toMatch(/^\d+\.\d+\.\d+$/);

    const lockRaw = await fs.readFile(path.resolve(rootDir, 'pnpm-lock.yaml'), 'utf8');
    expect(lockRaw).toContain('@img/sharp-linuxmusl-x64@');
    expect(lockRaw).toContain('@img/sharp-libvips-linuxmusl-x64@');
    expect(lockRaw).toContain('@img/sharp-linux-x64@');
    expect(lockRaw).toContain('@img/sharp-win32-x64@');
  });

  it('AC-4: includes sharp in next.config.mjs serverExternalPackages and verifies sharp WebP probe in Alpine Dockerfile', async () => {
    const nextConfigRaw = await fs.readFile(path.resolve(rootDir, 'next.config.mjs'), 'utf8');
    expect(nextConfigRaw).toContain('serverExternalPackages');
    expect(nextConfigRaw).toContain("'sharp'");

    const dockerfileRaw = await fs.readFile(path.resolve(rootDir, 'Dockerfile'), 'utf8');
    expect(dockerfileRaw).toContain('--ignore-scripts');
    expect(dockerfileRaw).toMatch(/USER\s+nodejs:nodejs/);
    expect(dockerfileRaw).toMatch(/RUN\s+node\s+-e\s+.*sharp.*webp/i);
  });

  it('AC-4: validates GALLERY_ENABLE_FFMPEG defaulting to false in src/env.ts and documents it in .env.example', async () => {
    const defaultParsed = validateServerEnv(baseValidEnv);
    expect(defaultParsed.GALLERY_ENABLE_FFMPEG).toBe('false');

    const enabledParsed = validateServerEnv({
      ...baseValidEnv,
      GALLERY_ENABLE_FFMPEG: 'true',
    });
    expect(enabledParsed.GALLERY_ENABLE_FFMPEG).toBe('true');

    expect(() =>
      validateServerEnv({
        ...baseValidEnv,
        GALLERY_ENABLE_FFMPEG: 'yes',
      }),
    ).toThrow(EnvValidationError);

    process.env.SKIP_ENV_VALIDATION = 'true';
    delete process.env.GALLERY_ENABLE_FFMPEG;
    expect(env.GALLERY_ENABLE_FFMPEG).toBe('false');

    process.env.GALLERY_ENABLE_FFMPEG = 'true';
    expect(env.GALLERY_ENABLE_FFMPEG).toBe('true');

    const envExample = await fs.readFile(path.resolve(rootDir, '.env.example'), 'utf8');
    expect(envExample).toContain('GALLERY_ENABLE_FFMPEG=false');
  });
});
