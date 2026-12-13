import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

vi.mock('server-only', () => ({}));

import { EnvValidationError, validateSecretStrength, validateServerEnv } from '@/env';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  StorageValidationError,
  validateStorageKey,
  resolveDefaultLocalStorageRoot,
  createLocalStorageDriver,
  createS3StorageDriver,
  resolveStorageDriver,
} from '@/server/storage/driver';
import {
  QUESTIONNAIRE_STORAGE_POLICY,
  validateQuestionnaireStorageKey,
  buildQuestionnaireStorageKey,
  deleteQuestionnaireFile,
  QuestionnaireStorageValidationError,
} from '@/server/questionnaires/storage';

const RECURSIVE_SRC_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.mjs', '.js']);

function extractStaticSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const importRegex = /(?:from|import)\s+['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(importRegex)) {
    const spec = match[1];
    if (spec) specifiers.push(spec);
  }
  return specifiers;
}

function extractServiceSection(composeContent: string, serviceName: 'web' | 'worker'): string {
  const lines = composeContent.split(/\r?\n/);
  const startHeader = `  ${serviceName}:`;
  const startIdx = lines.findIndex((line) => line === startHeader);
  if (startIdx < 0) return '';

  const collected: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines.at(i) ?? '';
    if (/^[a-z0-9_-]+:\s*$/i.test(line) || /^  [a-z0-9_-]+:\s*$/i.test(line)) {
      break;
    }
    collected.push(line);
  }
  return collected.join('\n');
}

function parseComposeServiceEnv(serviceSection: string): Map<string, string> {
  const envMap = new Map<string, string>();
  const lines = serviceSection.split(/\r?\n/);
  let inEnv = false;

  for (const line of lines) {
    if (/^\s{4}environment:\s*$/.test(line)) {
      inEnv = true;
      continue;
    }
    if (inEnv && /^\s{4}[a-z0-9_-]+:/i.test(line)) {
      break;
    }
    if (!inEnv) continue;

    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;

    const key = trimmed.slice(0, colonIdx).trim();
    let rawVal = trimmed.slice(colonIdx + 1).trim();
    if (
      (rawVal.startsWith("'") && rawVal.endsWith("'")) ||
      (rawVal.startsWith('"') && rawVal.endsWith('"'))
    ) {
      rawVal = rawVal.slice(1, -1);
    }
    envMap.set(key, rawVal);
  }

  return envMap;
}

function resolveComposeExpression(expr: string, runtimeVars: ReadonlyMap<string, string>): string {
  let current = expr;
  for (let pass = 0; pass < 5; pass++) {
    const startIdx = current.lastIndexOf('${');
    if (startIdx < 0) break;
    const endIdx = current.indexOf('}', startIdx + 2);
    if (endIdx < 0) break;

    const inner = current.slice(startIdx + 2, endIdx);
    const defaultSep = inner.indexOf(':-');
    const requiredSep = inner.indexOf(':?');

    let replacement = '';
    if (defaultSep >= 0 && (requiredSep < 0 || defaultSep < requiredSep)) {
      const varName = inner.slice(0, defaultSep);
      const fallback = inner.slice(defaultSep + 2);
      const provided = runtimeVars.get(varName);
      replacement = provided && provided.length > 0 ? provided : fallback;
    } else if (requiredSep >= 0) {
      const varName = inner.slice(0, requiredSep);
      const errMsg = inner.slice(requiredSep + 2);
      const provided = runtimeVars.get(varName);
      if (!provided || provided.length === 0) {
        throw new Error(`Missing required compose variable ${varName}: ${errMsg}`);
      }
      replacement = provided;
    } else {
      replacement = runtimeVars.get(inner) ?? '';
    }

    current = current.slice(0, startIdx) + replacement + current.slice(endIdx + 1);
  }
  return current;
}

function resolveComposeServiceEnv(
  rawEnv: ReadonlyMap<string, string>,
  runtimeVars: ReadonlyMap<string, string>,
): Record<string, string> {
  const resolvedEntries: [string, string][] = [];
  for (const [key, expr] of rawEnv.entries()) {
    resolvedEntries.push([key, resolveComposeExpression(expr, runtimeVars)]);
  }
  return Object.fromEntries(resolvedEntries);
}

describe('TASK-0078: Shared Storage Driver Security, Retention Bundle & Synology Parity (AC-4, AC-6, AC-7)', () => {
  let tmpStorageDir: string;

  beforeEach(async () => {
    tmpStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-shared-storage-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpStorageDir, { recursive: true, force: true });
  });

  it('AC-4: rejects path traversal, null bytes, backslashes, wrong extensions, and cross-domain prefix confusion', () => {
    const invalidQuestionnaireKeys = [
      '',
      'a'.repeat(252) + '.jpg',
      'contracts/2026/CTR-2026-0001-00000000-0000-0000-0000-000000000001.pdf',
      'questionnaires/2026/q1/../../secret.jpg',
      '../etc/passwd.jpg',
      '/questionnaires/2026/q1/f1.jpg',
      'questionnaires\\2026\\q1\\f1.jpg',
      'questionnaires/2026/q1/f1\0.jpg',
      'questionnaires/2026//q1/f1.jpg',
      'questionnaires/2026/q1/.hidden.jpg',
      'questionnaires/2026/q1/f1.svg',
      'questionnaires/2026/q1/f1.html',
      'questionnaires/2026/onlythree.jpg',
    ];

    for (const badKey of invalidQuestionnaireKeys) {
      expect(() => validateQuestionnaireStorageKey(badKey)).toThrow(InvalidStorageKeyError);
      expect(() => validateStorageKey(badKey, QUESTIONNAIRE_STORAGE_POLICY)).toThrow(
        InvalidStorageKeyError,
      );
    }

    expect(() => validateQuestionnaireStorageKey('questionnaires/notayear/q1/f1.jpg')).toThrow(
      InvalidStorageKeyError,
    );
    expect(() =>
      validateStorageKey('questionnaires/2026/q1/extra/f1.jpg', QUESTIONNAIRE_STORAGE_POLICY),
    ).toThrow(InvalidStorageKeyError);
    expect(() =>
      validateStorageKey(null as unknown as string, QUESTIONNAIRE_STORAGE_POLICY),
    ).toThrow(InvalidStorageKeyError);

    expect(() => buildQuestionnaireStorageKey('q1', '../bad', '.jpg')).toThrow(
      QuestionnaireStorageValidationError,
    );
    expect(() => buildQuestionnaireStorageKey('q1', 'f1', '.svg' as '.jpg')).toThrow(
      QuestionnaireStorageValidationError,
    );

    const validKey = 'questionnaires/2026/q-001/file-001.webp';
    expect(validateQuestionnaireStorageKey(validKey)).toBe(validKey);
    expect(() =>
      validateStorageKey(validKey, {
        allowedPrefix: 'contracts/',
        allowedExtensions: ['.pdf'],
      }),
    ).toThrow(InvalidStorageKeyError);
  });

  it('AC-4: local driver rejects symlinks via O_NOFOLLOW (or realpath fallback on Windows) on getObject, putObject, and deleteObject', async () => {
    const driver = createLocalStorageDriver({
      ...QUESTIONNAIRE_STORAGE_POLICY,
      storageDir: tmpStorageDir,
      maxByteSize: 10 * 1024 * 1024,
    });

    const validKey = 'questionnaires/2026/q-001/f-001.png';
    const validPath = path.resolve(tmpStorageDir, validKey);
    await fs.mkdir(path.dirname(validPath), { recursive: true });
    await fs.writeFile(validPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    // Directory target rejected
    const dirKey = 'questionnaires/2026/q-001/dir.png';
    await fs.mkdir(path.resolve(tmpStorageDir, dirKey), { recursive: true });
    await expect(driver.getObject(dirKey)).rejects.toThrow(InvalidStorageKeyError);
    await expect(driver.deleteObject(dirKey)).rejects.toThrow(InvalidStorageKeyError);

    // POSIX ELOOP on open() rejected across getObject, putObject, and deleteObject
    const eloopErr = Object.assign(new Error('ELOOP: too many levels of symbolic links'), {
      code: 'ELOOP',
    });
    const openSpy = vi.spyOn(fs, 'open');
    openSpy.mockRejectedValueOnce(eloopErr);
    await expect(driver.getObject(validKey)).rejects.toThrow(InvalidStorageKeyError);
    openSpy.mockRejectedValueOnce(eloopErr);
    await expect(driver.putObject(validKey, Buffer.from('test'))).rejects.toThrow(
      InvalidStorageKeyError,
    );
    openSpy.mockRejectedValueOnce(eloopErr);
    await expect(driver.deleteObject(validKey)).rejects.toThrow(InvalidStorageKeyError);
    openSpy.mockRestore();

    // Real symlink test (OS-aware)
    const outsideTarget = path.join(tmpStorageDir, 'outside.txt');
    await fs.writeFile(outsideTarget, Buffer.from('outside-secret'));
    const symlinkKey = 'questionnaires/2026/q-001/symlink.png';
    const symlinkPath = path.resolve(tmpStorageDir, symlinkKey);

    const oNoFollow = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
    if (oNoFollow) {
      await fs.symlink(outsideTarget, symlinkPath);
      await expect(driver.getObject(symlinkKey)).rejects.toThrow(InvalidStorageKeyError);
      await expect(driver.putObject(symlinkKey, Buffer.from('overwrite'))).rejects.toThrow(
        InvalidStorageKeyError,
      );
      await expect(driver.deleteObject(symlinkKey)).rejects.toThrow(InvalidStorageKeyError);
      // Outside target must remain intact
      expect((await fs.readFile(outsideTarget)).toString('utf8')).toBe('outside-secret');
    } else {
      const realpathSpy = vi
        .spyOn(fs, 'realpath')
        .mockResolvedValueOnce(await fs.realpath(tmpStorageDir))
        .mockResolvedValueOnce(path.resolve(os.tmpdir(), 'outside.txt'));
      await expect(driver.getObject(validKey)).rejects.toThrow(InvalidStorageKeyError);
      realpathSpy.mockRestore();

      const deleteRealpathSpy = vi
        .spyOn(fs, 'realpath')
        .mockResolvedValueOnce(await fs.realpath(tmpStorageDir))
        .mockResolvedValueOnce(path.resolve(os.tmpdir(), 'outside.txt'));
      await expect(driver.deleteObject(validKey)).rejects.toThrow(InvalidStorageKeyError);
      deleteRealpathSpy.mockRestore();
    }

    // Missing object & size cap validation
    const missingKey = 'questionnaires/2026/q-001/missing.png';
    await expect(driver.getObject(missingKey)).rejects.toThrow(StorageObjectNotFoundError);
    await expect(
      deleteQuestionnaireFile(missingKey, { storageDir: tmpStorageDir }),
    ).resolves.toBeUndefined();
    await expect(driver.putObject(validKey, Buffer.alloc(10 * 1024 * 1024 + 1))).rejects.toThrow(
      StorageValidationError,
    );
  });

  it('I1-V04: putObject unconditionally rejects intermediate symlinked parent directory via realpath before fs.open', async () => {
    const driver = createLocalStorageDriver({
      ...QUESTIONNAIRE_STORAGE_POLICY,
      storageDir: tmpStorageDir,
      maxByteSize: 10 * 1024 * 1024,
    });

    const targetKey = 'questionnaires/2026/q-002/f-002.jpg';
    const outsideDir = path.resolve(os.tmpdir(), 'outside-symlink-parent');
    const realpathSpy = vi
      .spyOn(fs, 'realpath')
      .mockResolvedValueOnce(await fs.realpath(tmpStorageDir))
      .mockResolvedValueOnce(outsideDir);
    const openSpy = vi.spyOn(fs, 'open');

    await expect(driver.putObject(targetKey, Buffer.from([0xff, 0xd8, 0xff]))).rejects.toThrow(
      InvalidStorageKeyError,
    );
    expect(openSpy).not.toHaveBeenCalled();

    realpathSpy.mockRestore();
    openSpy.mockRestore();
  });

  it('AC-4: S3 shared driver validates config, signs requests with extension MIME type, and enforces maxByteSize', async () => {
    const uploadedHeaders: Headers[] = [];
    const fetchMock = vi.fn((_input: string | URL, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      uploadedHeaders.push(headers);
      if (init?.method === 'PUT') {
        return Promise.resolve(new Response(null, { status: 200 }));
      }
      if (init?.method === 'GET') {
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });

    const driver = createS3StorageDriver({
      ...QUESTIONNAIRE_STORAGE_POLICY,
      endpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      accessKey: 'access-key',
      secretKey: 'secret-key-long-enough',
      bucket: 'ownlight-uploads',
      maxByteSize: 1024,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await driver.putObject('questionnaires/2026/q1/f1.webp', Buffer.from('RIFF\0\0\0\0WEBP'));
    expect(uploadedHeaders[0]?.get('content-type')).toBe('image/webp');
    await expect(
      driver.putObject('questionnaires/2026/q1/f1.webp', Buffer.alloc(1025)),
    ).rejects.toThrow(StorageValidationError);
    await expect(driver.getObject('questionnaires/2026/q1/f1.webp')).resolves.toBeInstanceOf(
      Buffer,
    );
    await expect(driver.deleteObject('questionnaires/2026/q1/f1.webp')).resolves.toBeUndefined();

    // Unknown extension falls back to application/octet-stream, null body arrayBuffer size check & 404/500 errors
    const missingS3 = createS3StorageDriver({
      allowedPrefix: 'questionnaires/',
      allowedExtensions: ['.bin', '.webp'],
      endpoint: 'http://127.0.0.1:9000',
      region: 'us-east-1',
      accessKey: 'access-key',
      secretKey: 'secret-key-long-enough',
      bucket: 'ownlight-uploads',
      maxByteSize: 8,
      fetchFn: (_url, init) => {
        if (init?.method === 'PUT') return Promise.resolve(new Response(null, { status: 200 }));
        if (init?.method === 'GET') {
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers(),
            body: null,
            arrayBuffer: () => Promise.resolve(new ArrayBuffer(16)),
          } as unknown as Response);
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });
    await missingS3.putObject('questionnaires/2026/q1/raw.bin', Buffer.from([1, 2]));
    await expect(missingS3.getObject('questionnaires/2026/q1/raw.bin')).rejects.toThrow(
      StorageValidationError,
    );
    await expect(missingS3.deleteObject('questionnaires/2026/q1/raw.bin')).resolves.toBeUndefined();

    // resolveDefaultLocalStorageRoot env lookup & resolveStorageDriver branches
    const prevQDir = process.env.QUESTIONNAIRES_STORAGE_DIR;
    const prevDriver = process.env.STORAGE_DRIVER;
    const prevEndpoint = process.env.STORAGE_ENDPOINT;
    try {
      process.env.QUESTIONNAIRES_STORAGE_DIR = tmpStorageDir;
      expect(resolveDefaultLocalStorageRoot(undefined, ['QUESTIONNAIRES_STORAGE_DIR'])).toBe(
        path.resolve(tmpStorageDir),
      );

      process.env.STORAGE_DRIVER = 's3';
      process.env.STORAGE_ENDPOINT = 'http://127.0.0.1:9000';
      const s3Resolved = resolveStorageDriver(QUESTIONNAIRE_STORAGE_POLICY);
      expect(typeof s3Resolved.putObject).toBe('function');

      delete process.env.STORAGE_DRIVER;
      const localResolved = resolveStorageDriver({
        ...QUESTIONNAIRE_STORAGE_POLICY,
        storageDir: tmpStorageDir,
      });
      expect(typeof localResolved.getObject).toBe('function');
    } finally {
      if (prevQDir === undefined) delete process.env.QUESTIONNAIRES_STORAGE_DIR;
      else process.env.QUESTIONNAIRES_STORAGE_DIR = prevQDir;
      if (prevDriver === undefined) delete process.env.STORAGE_DRIVER;
      else process.env.STORAGE_DRIVER = prevDriver;
      if (prevEndpoint === undefined) delete process.env.STORAGE_ENDPOINT;
      else process.env.STORAGE_ENDPOINT = prevEndpoint;
    }
  });

  it('AC-6: storage driver and questionnaire storage have zero next/headers transitive imports and build-retention bundles cleanly', async () => {
    const rootDir = path.resolve(import.meta.dirname, '../..');
    const srcRoot = path.resolve(rootDir, 'src');

    const roots = [
      path.resolve(srcRoot, 'server/storage/driver.ts'),
      path.resolve(srcRoot, 'server/questionnaires/exif-strip.ts'),
      path.resolve(srcRoot, 'server/questionnaires/storage.ts'),
    ];

    const visited = new Set<string>();
    const queue = [...roots];

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current || visited.has(current)) continue;
      visited.add(current);

      const content = await fs.readFile(current, 'utf8');
      const specs = extractStaticSpecifiers(content);
      for (const spec of specs) {
        expect(spec).not.toBe('next/headers');
        expect(spec).not.toMatch(/^next\//);

        let resolved: string | null = null;
        if (spec.startsWith('@/')) {
          resolved = path.resolve(srcRoot, spec.slice(2));
        } else if (spec.startsWith('.')) {
          resolved = path.resolve(path.dirname(current), spec);
        }

        if (resolved) {
          for (const candidate of [
            resolved,
            `${resolved}.ts`,
            `${resolved}.tsx`,
            path.join(resolved, 'index.ts'),
          ]) {
            const ext = path.extname(candidate);
            if (!RECURSIVE_SRC_EXTENSIONS.has(ext)) continue;
            try {
              const stat = await fs.stat(candidate);
              if (stat.isFile()) {
                queue.push(candidate);
                break;
              }
            } catch {
              // continue probing candidate paths
            }
          }
        }
      }
    }

    // Execute scripts/build-retention.mjs buildRetention() and verify dist/retention/worker.mjs has zero next/headers references
    const buildRetentionMod = (await import('../../scripts/build-retention.mjs')) as {
      buildRetention: () => Promise<{ errors: unknown[] }>;
    };
    const buildResult = await buildRetentionMod.buildRetention();
    expect(buildResult.errors).toHaveLength(0);

    const workerBundle = await fs.readFile(
      path.resolve(rootDir, 'dist/retention/worker.mjs'),
      'utf8',
    );
    expect(workerBundle).not.toContain('next/headers');
  });

  it('AC-7 / I1-V01 / I1-V02 / I1-V03: compose.synology.yml, Dockerfile, and docker-publish.yml enforce /app/.storage shared volume parity and pass validateServerEnv/validateSecretStrength', async () => {
    const rootDir = path.resolve(import.meta.dirname, '../..');
    const composeContent = await fs.readFile(path.resolve(rootDir, 'compose.synology.yml'), 'utf8');
    const dockerfileContent = await fs.readFile(path.resolve(rootDir, 'Dockerfile'), 'utf8');
    const dockerPublishContent = await fs.readFile(
      path.resolve(rootDir, '.github/workflows/docker-publish.yml'),
      'utf8',
    );

    const webSection = extractServiceSection(composeContent, 'web');
    const workerSection = extractServiceSection(composeContent, 'worker');

    expect(webSection).toMatch(/-\s*storage_data:\/app\/\.storage/);
    expect(workerSection).toMatch(/-\s*storage_data:\/app\/\.storage/);
    expect(composeContent).toMatch(
      /volumes:\s*[\s\S]*storage_data:\s*\n\s*name:\s*ownlight_storage_data/,
    );

    // I1-V02: Dockerfile must pre-create /app/.storage owned by nodejs:nodejs (0700) before USER nodejs:nodejs
    const userDirectiveIdx = dockerfileContent.indexOf('USER nodejs:nodejs');
    const storageMkdirIdx = dockerfileContent.indexOf(
      'RUN mkdir -p /app/.storage && chown nodejs:nodejs /app/.storage && chmod 0700 /app/.storage',
    );
    expect(userDirectiveIdx).toBeGreaterThan(0);
    expect(storageMkdirIdx).toBeGreaterThan(0);
    expect(storageMkdirIdx).toBeLessThan(userDirectiveIdx);

    // I1-V02 / I1-V03: docker-publish.yml mounts shared storage volume at /app/.storage in web and worker smoke tests
    expect(dockerPublishContent).toContain('-v "${STORAGE_VOL}:/app/.storage"');
    expect(dockerPublishContent).toContain('-e STORAGE_LOCAL_DIR=/app/.storage');
    expect(dockerPublishContent).toContain('/app/.storage/questionnaires/2026/smoke/probe.txt');

    // I1-V01 / I1-V03: Parse web & worker environments from compose.synology.yml and validate with validateServerEnv() & validateSecretStrength()
    const strongHexA = 'a1b2c3d4'.repeat(8);
    const strongHexB = 'b2c3d4e5'.repeat(8);
    const strongHexC = 'c3d4e5f6'.repeat(8);
    const runtimeVars = new Map<string, string>([
      ['POSTGRES_APP_PASSWORD', 'AppDbCred987654321!'],
      ['POSTGRES_MIGRATOR_PASSWORD', 'MigDbCred987654321!'],
      ['AUTH_SECRET', strongHexA],
      ['AUTH_URL', 'https://studio.ownlight.test:3030'],
      ['ENCRYPTION_KEY', strongHexB],
      ['STORAGE_ACCESS_KEY', 'synology-storage-key'],
      ['STORAGE_SECRET_KEY', strongHexC],
    ]);

    const webRawEnv = parseComposeServiceEnv(webSection);
    const workerRawEnv = parseComposeServiceEnv(workerSection);

    const resolvedWebEnv = resolveComposeServiceEnv(webRawEnv, runtimeVars);
    const resolvedWorkerEnv = resolveComposeServiceEnv(workerRawEnv, runtimeVars);

    expect(resolvedWebEnv.STORAGE_LOCAL_DIR).toBe('/app/.storage');
    expect(resolvedWorkerEnv.STORAGE_LOCAL_DIR).toBe('/app/.storage');

    const validatedWeb = validateServerEnv(resolvedWebEnv);
    const validatedWorker = validateServerEnv(resolvedWorkerEnv);

    expect(validatedWeb.NODE_ENV).toBe('production');
    expect(validatedWorker.NODE_ENV).toBe('production');
    expect(() => {
      validateSecretStrength(validatedWeb.AUTH_SECRET, 'AUTH_SECRET');
    }).not.toThrow();
    expect(() => {
      validateSecretStrength(validatedWeb.ENCRYPTION_KEY, 'ENCRYPTION_KEY');
    }).not.toThrow();
    expect(() => {
      validateSecretStrength(validatedWeb.STORAGE_SECRET_KEY, 'STORAGE_SECRET_KEY');
    }).not.toThrow();

    // Fail-closed: missing or weak secret rejects both compose resolution and validateServerEnv()
    const missingAuthVars = new Map(runtimeVars);
    missingAuthVars.delete('AUTH_SECRET');
    expect(() => resolveComposeServiceEnv(webRawEnv, missingAuthVars)).toThrow(
      /Missing required compose variable AUTH_SECRET/,
    );

    const weakSecretWebEnv = { ...resolvedWebEnv, AUTH_SECRET: 'weak-short-val' };
    expect(() => validateServerEnv(weakSecretWebEnv)).toThrow(EnvValidationError);
    const weakStorageWorkerEnv = { ...resolvedWorkerEnv, STORAGE_SECRET_KEY: 'too-short' };
    expect(() => validateServerEnv(weakStorageWorkerEnv)).toThrow(EnvValidationError);
  });
});
