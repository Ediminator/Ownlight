import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

vi.mock('server-only', () => ({}));

import { logger } from '@/server/log';
import { InvalidStorageKeyError, createLocalStorageDriver } from '@/server/storage/driver';
import { UnsupportedUploadTypeError } from '@/server/questionnaires/exif-strip';
import {
  QUESTIONNAIRE_STORAGE_POLICY,
  TamperedQuestionnaireFileError,
  QuestionnaireFileNotFoundError,
  QuestionnaireStorageValidationError,
  saveQuestionnaireFile,
  readQuestionnaireFile,
  deleteQuestionnaireFile,
  createQuestionnaireErasureStorageDeleter,
} from '@/server/questionnaires/storage';

function buildJpegWithExif(): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0Payload = Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'ascii');
  const app0 = Buffer.concat([
    Buffer.from([0xff, 0xe0, 0x00, app0Payload.byteLength + 2]),
    app0Payload,
  ]);
  const app1Payload = Buffer.from('Exif\0\0MM\0*\0\0\0\x08GPS=48.1351,11.5820', 'ascii');
  const app1 = Buffer.concat([
    Buffer.from([0xff, 0xe1, 0x00, app1Payload.byteLength + 2]),
    app1Payload,
  ]);
  const sof0 = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0x11, 0x22]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([soi, app0, app1, sof0, sos, eoi]);
}

describe('TASK-0078: Questionnaire Private Storage & Tamper Verification Integration (AC-1, AC-2, AC-3, AC-4)', () => {
  let tmpStorageDir: string;
  const originalStorageDir = process.env.STORAGE_LOCAL_DIR;

  beforeEach(async () => {
    tmpStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ownlight-q-storage-'));
    process.env.STORAGE_LOCAL_DIR = tmpStorageDir;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (originalStorageDir === undefined) {
      delete process.env.STORAGE_LOCAL_DIR;
    } else {
      process.env.STORAGE_LOCAL_DIR = originalStorageDir;
    }
    await fs.rm(tmpStorageDir, { recursive: true, force: true });
  });

  it('AC-1 & AC-3: saveQuestionnaireFile strips EXIF, stores under canonical key, verifies SHA-256 on read, and deletes cleanly via erasure deleter', async () => {
    const rawJpeg = buildJpegWithExif();
    const questionnaireId = '01930000-0000-7000-8000-000000000201';
    const fileId = '01930000-0000-7000-8000-000000000202';
    const fixedDate = new Date('2026-12-13T10:00:00.000Z');

    const saved = await saveQuestionnaireFile({
      questionnaireId,
      fileId,
      rawBuffer: rawJpeg,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      maxFileSizeBytes: 5 * 1024 * 1024,
      now: fixedDate,
    });

    expect(saved.storageKey).toBe(`questionnaires/2026/${questionnaireId}/${fileId}.jpg`);
    expect(saved.mimeType).toBe('image/jpeg');
    expect(saved.exifStripped).toBe(true);
    expect(saved.byteSize).toBeLessThan(rawJpeg.byteLength);

    const diskPath = path.resolve(tmpStorageDir, saved.storageKey);
    const diskBytes = await fs.readFile(diskPath);
    expect(diskBytes.byteLength).toBe(saved.byteSize);
    expect(diskBytes.toString('ascii')).not.toContain('GPS=48.1351');
    expect(createHash('sha256').update(diskBytes).digest('hex')).toBe(saved.sha256);

    const readBack = await readQuestionnaireFile(saved.storageKey, saved.sha256);
    expect(readBack.equals(diskBytes)).toBe(true);

    // Passing explicit StorageDriver directly works for read, delete, and erasure deleter
    const explicitDriver = createLocalStorageDriver({
      ...QUESTIONNAIRE_STORAGE_POLICY,
      storageDir: tmpStorageDir,
    });
    const readViaDriver = await readQuestionnaireFile(
      saved.storageKey,
      saved.sha256,
      explicitDriver,
    );
    expect(readViaDriver.equals(diskBytes)).toBe(true);

    // Oversized file on disk mapped to QuestionnaireStorageValidationError
    const smallLimitDriver = createLocalStorageDriver({
      ...QUESTIONNAIRE_STORAGE_POLICY,
      storageDir: tmpStorageDir,
      maxByteSize: 8,
    });
    await expect(
      readQuestionnaireFile(saved.storageKey, saved.sha256, smallLimitDriver),
    ).rejects.toThrow(QuestionnaireStorageValidationError);

    // Erasure deleter removes the object and is idempotent
    const erasureDeleter = createQuestionnaireErasureStorageDeleter(explicitDriver);
    await erasureDeleter(saved.storageKey);
    await expect(fs.access(diskPath)).rejects.toThrow();
    await expect(
      deleteQuestionnaireFile(saved.storageKey, explicitDriver),
    ).resolves.toBeUndefined();
    await expect(readQuestionnaireFile(saved.storageKey, saved.sha256)).rejects.toThrow(
      QuestionnaireFileNotFoundError,
    );
  });

  it('AC-3: detects single-byte storage tampering, throws TamperedQuestionnaireFileError, and logs security alert without PII', async () => {
    const pdf = Buffer.from('%PDF-1.7\n%Moodboard PDF attachment\n%%EOF\n', 'utf8');
    const saved = await saveQuestionnaireFile({
      questionnaireId: '01930000-0000-7000-8000-000000000203',
      fileId: '01930000-0000-7000-8000-000000000204',
      rawBuffer: pdf,
      now: new Date('2026-12-13T10:00:00.000Z'),
    });

    expect(saved.exifStripped).toBe(false);
    expect(saved.mimeType).toBe('application/pdf');

    // Flip a single byte in storage
    const diskPath = path.resolve(tmpStorageDir, saved.storageKey);
    const mutated = Buffer.from(pdf);
    mutated[12] = (mutated[12] ?? 0) ^ 0x01;
    await fs.writeFile(diskPath, mutated);

    const errorSpy = vi.spyOn(logger, 'error');
    await expect(readQuestionnaireFile(saved.storageKey, saved.sha256)).rejects.toThrow(
      TamperedQuestionnaireFileError,
    );

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [logPayload, logMsg] = errorSpy.mock.calls[0] as [Record<string, unknown>, string];
    expect(logPayload.storageKey).toBe(saved.storageKey);
    expect(logPayload.expectedSha256).toBe(saved.sha256);
    expect(logPayload.actualSha256).not.toBe(saved.sha256);
    expect(logMsg).toContain('SECURITY ALERT');
  });

  it('AC-2 & AC-4: rejects malicious SVG/HTML payloads before writing anything and rejects cross-domain or malformed keys', async () => {
    const svgPayload = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8',
    );
    await expect(
      saveQuestionnaireFile({
        questionnaireId: '01930000-0000-7000-8000-000000000205',
        fileId: '01930000-0000-7000-8000-000000000206',
        rawBuffer: svgPayload,
      }),
    ).rejects.toThrow(UnsupportedUploadTypeError);

    // Ensure zero files were written into storage dir
    const entries = await fs.readdir(tmpStorageDir);
    expect(entries).toHaveLength(0);

    // Cross-domain contracts/ key and traversal keys rejected on questionnaire helpers
    const validSha = 'a'.repeat(64);
    await expect(
      readQuestionnaireFile('contracts/2026/CTR-2026-0001.pdf', validSha),
    ).rejects.toThrow(InvalidStorageKeyError);
    await expect(deleteQuestionnaireFile('contracts/2026/CTR-2026-0001.pdf')).rejects.toThrow(
      InvalidStorageKeyError,
    );
    await expect(
      readQuestionnaireFile('questionnaires/2026/q1/f1.jpg', 'not-a-sha256'),
    ).rejects.toThrow(QuestionnaireStorageValidationError);
    await expect(
      saveQuestionnaireFile({
        questionnaireId: '../escape',
        fileId: 'f1',
        rawBuffer: buildJpegWithExif(),
      }),
    ).rejects.toThrow(QuestionnaireStorageValidationError);
  });
});
