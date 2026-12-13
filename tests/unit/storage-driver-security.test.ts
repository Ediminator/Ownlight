import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

vi.mock('server-only', () => ({}));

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

  it('AC-7: compose.synology.yml mounts shared storage_data:/app/.storage across both web and worker with STORAGE_LOCAL_DIR', async () => {
    const rootDir = path.resolve(import.meta.dirname, '../..');
    const composeContent = await fs.readFile(path.resolve(rootDir, 'compose.synology.yml'), 'utf8');

    const webSection =
      composeContent.split(/web:\s*\n/)[1]?.split(/\n\s{2}[a-z0-9_-]+:\s*\n/)[0] ?? '';
    const workerSection =
      composeContent.split(/worker:\s*\n/)[1]?.split(/\n\s{2}[a-z0-9_-]+:\s*\n/)[0] ?? '';

    expect(webSection).toMatch(
      /STORAGE_LOCAL_DIR:\s*['"]\$\{STORAGE_LOCAL_DIR:-\/app\/\.storage\}['"]/,
    );
    expect(workerSection).toMatch(
      /STORAGE_LOCAL_DIR:\s*['"]\$\{STORAGE_LOCAL_DIR:-\/app\/\.storage\}['"]/,
    );
    expect(webSection).toMatch(/-\s*storage_data:\/app\/\.storage/);
    expect(workerSection).toMatch(/-\s*storage_data:\/app\/\.storage/);

    expect(composeContent).toMatch(
      /volumes:\s*[\s\S]*storage_data:\s*\n\s*name:\s*ownlight_storage_data/,
    );
  });
});
