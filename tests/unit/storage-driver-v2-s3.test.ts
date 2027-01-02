import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';

vi.mock('server-only', () => ({}));

import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  StorageRangeNotSatisfiableError,
  StorageValidationError,
  createS3StorageDriver,
  validateStoragePrefix,
  type StorageDriverPolicy,
} from '@/server/storage/driver';

const GALLERY_TEST_POLICY: StorageDriverPolicy = {
  allowedPrefix: 'galleries/',
  allowedExtensions: ['.jpg', '.jpeg', '.png', '.webp', '.mp4', '.mov', '.webm'],
  minSegments: 3,
  maxByteSize: 10 * 1024 * 1024,
  streamTimeoutMs: 5_000,
};

function makeDriver(
  fetchFn: typeof fetch,
  maxByteSize = 10 * 1024 * 1024,
  streamTimeoutMs = 5_000,
) {
  return createS3StorageDriver({
    ...GALLERY_TEST_POLICY,
    maxByteSize,
    streamTimeoutMs,
    endpoint: 'http://127.0.0.1:9000',
    region: 'eu-central-1',
    accessKey: 'test-access-key-001',
    secretKey: 'test-secret-key-never-logged-1234567890',
    bucket: 'ownlight-uploads',
    fetchFn,
  });
}

function makeStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks.at(index);
      if (chunk) {
        controller.enqueue(chunk);
        index += 1;
      } else {
        controller.close();
      }
    },
  });
}

async function readStreamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const parts: Buffer[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

describe('TASK-0118 AC-2: S3StorageDriver v2 SigV4 Streaming, Range, Multipart & deletePrefix', () => {
  it('AC-2: headObject signs SigV4 HEAD, returns byteSize & contentType, and maps 404 to null', async () => {
    const seenRequests: { method: string; url: string; headers: Headers }[] = [];
    const fetchMock = vi.fn((input: string | URL, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      seenRequests.push({ method: init?.method ?? 'GET', url: String(input), headers });
      if (String(input).includes('missing.mp4')) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      if (String(input).includes('error.mp4')) {
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      if (String(input).includes('no-headers.mp4')) {
        return Promise.resolve(new Response(null, { status: 200 }));
      }
      return Promise.resolve(
        new Response(null, {
          status: 200,
          headers: {
            'content-length': '1048576',
            'content-type': 'video/mp4',
          },
        }),
      );
    });

    const driver = makeDriver(fetchMock as unknown as typeof fetch);

    const head = await driver.headObject('galleries/g1/orig/video-1.mp4');
    expect(head).toEqual({ byteSize: 1_048_576, contentType: 'video/mp4' });
    expect(seenRequests[0]?.method).toBe('HEAD');
    expect(seenRequests[0]?.headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=test-access-key-001\/\d{8}\/eu-central-1\/s3\/aws4_request, SignedHeaders=.*host.*x-amz-content-sha256.*x-amz-date.*, Signature=[0-9a-f]{64}$/,
    );
    expect(seenRequests[0]?.headers.get('x-amz-content-sha256')).toBe(
      createHash('sha256').update('').digest('hex'),
    );

    expect(await driver.headObject('galleries/g1/orig/no-headers.mp4')).toEqual({ byteSize: 0 });

    const missing = await driver.headObject('galleries/g1/orig/missing.mp4');
    expect(missing).toBeNull();

    await expect(driver.headObject('galleries/g1/orig/error.mp4')).rejects.toThrow(/503/);
  });

  it('AC-2: putStream streams ReadableStream & AsyncIterable, sets UNSIGNED-PAYLOAD SigV4 + video MIME, and enforces bounds/abort/timeout', async () => {
    const captured: { method: string; url: string; headers: Headers; body: Buffer }[] = [];
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      let bodyBuf: Buffer = Buffer.alloc(0);
      if (init?.body instanceof ReadableStream) {
        bodyBuf = await readStreamToBuffer(init.body as ReadableStream<Uint8Array>);
      }
      captured.push({ method: init?.method ?? 'GET', url: String(input), headers, body: bodyBuf });
      if (String(input).includes('server-fail.mp4')) {
        return new Response(null, { status: 502 });
      }
      return new Response(null, { status: 200 });
    });

    const driver = makeDriver(fetchMock as unknown as typeof fetch, 1024, 50);

    const chunk1 = Buffer.from('0123456789');
    const chunk2 = Buffer.from('abcdef');
    await driver.putStream('galleries/g1/orig/clip.webm', makeStream([chunk1, chunk2]), {
      contentLength: 16,
      contentType: 'video/webm',
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]?.method).toBe('PUT');
    expect(captured[0]?.body.toString('utf8')).toBe('0123456789abcdef');
    expect(captured[0]?.headers.get('content-type')).toBe('video/webm');
    expect(captured[0]?.headers.get('x-amz-content-sha256')).toBe('UNSIGNED-PAYLOAD');
    expect(captured[0]?.headers.get('authorization')).toContain('AWS4-HMAC-SHA256');

    // AsyncIterable input
    async function* asyncGen(): AsyncGenerator<Uint8Array> {
      await Promise.resolve();
      yield Buffer.from('async-');
      yield Buffer.from('part');
    }
    await driver.putStream('galleries/g1/orig/async.mov', asyncGen());
    expect(captured[1]?.headers.get('content-type')).toBe('video/quicktime');
    expect(captured[1]?.body.toString('utf8')).toBe('async-part');

    // Rejects invalid contentLength, oversized stream, mismatch, server 502, and abort signal
    await expect(
      driver.putStream('galleries/g1/orig/bad-len.mp4', makeStream([Buffer.from('a')]), {
        contentLength: -1,
      }),
    ).rejects.toThrow(StorageValidationError);

    await expect(
      driver.putStream('galleries/g1/orig/too-big.mp4', makeStream([Buffer.alloc(2048)])),
    ).rejects.toThrow(StorageValidationError);

    await expect(
      driver.putStream('galleries/g1/orig/mismatch.mov', makeStream([Buffer.from('abc')]), {
        contentLength: 10,
      }),
    ).rejects.toThrow(StorageValidationError);

    await expect(
      driver.putStream('galleries/g1/orig/server-fail.mp4', makeStream([Buffer.from('abc')])),
    ).rejects.toThrow(/502/);

    const abortController = new AbortController();
    abortController.abort();
    await expect(
      driver.putStream('galleries/g1/orig/aborted.mp4', makeStream([Buffer.from('abc')]), {
        signal: abortController.signal,
      }),
    ).rejects.toThrow(StorageValidationError);

    // Slow stream triggers inactivity timeout
    const stalledStream = new ReadableStream<Uint8Array>({
      async pull() {
        await new Promise((r) => setTimeout(r, 150));
      },
    });
    await expect(
      driver.putStream('galleries/g1/orig/stalled.mp4', stalledStream, {
        inactivityTimeoutMs: 25,
      }),
    ).rejects.toThrow(StorageValidationError);
  });

  it('AC-2: getStream sends SigV4 Range header, handles null body / oversized response, and maps 404/416/500 deterministically', async () => {
    const payload = Buffer.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    const seenHeaders: Headers[] = [];

    const fetchMock = vi.fn((input: string | URL, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      seenHeaders.push(headers);
      const urlStr = String(input);

      if (urlStr.includes('missing.mp4')) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      if (urlStr.includes('bad-range.mp4')) {
        return Promise.resolve(new Response(null, { status: 416 }));
      }
      if (urlStr.includes('boom.mp4')) {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      if (urlStr.includes('huge-header.mp4')) {
        return Promise.resolve(
          new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { 'content-length': '999999999' },
          }),
        );
      }
      if (urlStr.includes('null-body-ok.mp4')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          body: null,
          arrayBuffer: () => Promise.resolve(new Uint8Array([65, 66, 67]).buffer),
        } as unknown as Response);
      }
      if (urlStr.includes('null-body-huge.mp4')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          body: null,
          arrayBuffer: () => Promise.resolve(new ArrayBuffer(2048)),
        } as unknown as Response);
      }

      const rangeHeader = headers.get('range');
      if (rangeHeader === 'bytes=4-9') {
        const slice = payload.subarray(4, 10);
        return Promise.resolve(
          new Response(new Uint8Array(slice), {
            status: 206,
            headers: {
              'content-range': `bytes 4-9/${String(payload.byteLength)}`,
              'content-length': String(slice.byteLength),
            },
          }),
        );
      }

      return Promise.resolve(
        new Response(new Uint8Array(payload), {
          status: 200,
          headers: { 'content-length': String(payload.byteLength) },
        }),
      );
    });

    const driver = makeDriver(fetchMock as unknown as typeof fetch, 1024);

    const rangeStream = await driver.getStream('galleries/g1/orig/video.mp4', {
      range: { start: 4, end: 9 },
    });
    const sliceBuf = await readStreamToBuffer(rangeStream);
    expect(sliceBuf.toString('utf8')).toBe('EFGHIJ');
    expect(seenHeaders[0]?.get('range')).toBe('bytes=4-9');
    expect(seenHeaders[0]?.get('authorization')).toContain('SignedHeaders=');
    expect(seenHeaders[0]?.get('authorization')).toContain('range');

    const nullBodyBuf = await readStreamToBuffer(
      await driver.getStream('galleries/g1/orig/null-body-ok.mp4'),
    );
    expect(nullBodyBuf.toString('utf8')).toBe('ABC');

    await expect(driver.getStream('galleries/g1/orig/huge-header.mp4')).rejects.toThrow(
      StorageValidationError,
    );
    await expect(driver.getStream('galleries/g1/orig/null-body-huge.mp4')).rejects.toThrow(
      StorageValidationError,
    );
    await expect(driver.getStream('galleries/g1/orig/missing.mp4')).rejects.toThrow(
      StorageObjectNotFoundError,
    );
    await expect(
      driver.getStream('galleries/g1/orig/bad-range.mp4', { range: { start: 999, end: 1005 } }),
    ).rejects.toThrow(StorageRangeNotSatisfiableError);
    await expect(driver.getStream('galleries/g1/orig/boom.mp4')).rejects.toThrow(/500/);
    await expect(
      driver.getStream('galleries/g1/orig/video.mp4', { range: { start: 10, end: 5 } }),
    ).rejects.toThrow(StorageValidationError);
  });

  it('AC-2: S3 SigV4 multipart upload lifecycle (create -> uploadPart -> complete -> abort) & error branches', async () => {
    const calls: { method: string; url: string; bodyText: string; headers: Headers }[] = [];
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      let bodyText = '';
      if (init?.body instanceof Uint8Array) {
        bodyText = Buffer.from(init.body).toString('utf8');
      } else if (typeof init?.body === 'string') {
        bodyText = init.body;
      } else if (init?.body instanceof ReadableStream) {
        bodyText = (await readStreamToBuffer(init.body as ReadableStream<Uint8Array>)).toString(
          'utf8',
        );
      }
      calls.push({ method, url, bodyText, headers });

      if (method === 'POST' && url.includes('?uploads=') && url.includes('fail-create')) {
        return new Response(null, { status: 500 });
      }
      if (method === 'POST' && url.includes('?uploads=') && url.includes('no-id')) {
        return new Response('<InitiateMultipartUploadResult/>', { status: 200 });
      }
      if (method === 'POST' && url.includes('?uploads=')) {
        return new Response(
          '<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><UploadId>s3-upload-id-999</UploadId></InitiateMultipartUploadResult>',
          { status: 200 },
        );
      }
      if (method === 'PUT' && url.includes('partNumber=1') && url.includes('fail-part')) {
        return new Response(null, { status: 500 });
      }
      if (method === 'PUT' && url.includes('partNumber=1')) {
        return new Response(null, { status: 200, headers: { etag: '"etag-part-1"' } });
      }
      if (method === 'PUT' && url.includes('partNumber=2')) {
        return new Response(null, { status: 200, headers: { etag: '"etag-part-2"' } });
      }
      if (method === 'POST' && url.includes('uploadId=xml-err-id')) {
        return new Response('<Error><Code>InvalidPart</Code></Error>', { status: 200 });
      }
      if (method === 'POST' && url.includes('uploadId=http-err-id')) {
        return new Response(null, { status: 500 });
      }
      if (method === 'POST' && url.includes('uploadId=s3-upload-id-999')) {
        return new Response(
          '<CompleteMultipartUploadResult><Key>galleries/g1/orig/clip.mp4</Key></CompleteMultipartUploadResult>',
          { status: 200 },
        );
      }
      if (method === 'DELETE' && url.includes('uploadId=abort-id-1')) {
        return new Response(null, { status: 204 });
      }
      if (method === 'DELETE' && url.includes('uploadId=missing-abort')) {
        return new Response(null, { status: 404 });
      }
      if (method === 'DELETE' && url.includes('uploadId=fail-abort')) {
        return new Response(null, { status: 500 });
      }
      return new Response(null, { status: 400 });
    });

    const driver = makeDriver(fetchMock as unknown as typeof fetch, 1024);
    const uploadId = await driver.createMultipartUpload('galleries/g1/orig/clip.mp4', 'video/mp4');
    expect(uploadId).toBe('s3-upload-id-999');

    await expect(driver.createMultipartUpload('galleries/g1/orig/fail-create.mp4')).rejects.toThrow(
      /500/,
    );
    await expect(driver.createMultipartUpload('galleries/g1/orig/no-id.mp4')).rejects.toThrow(
      /UploadId/,
    );

    const part1 = await driver.uploadPart(
      'galleries/g1/orig/clip.mp4',
      uploadId,
      1,
      Buffer.from('hello '),
    );
    const part2 = await driver.uploadPart(
      'galleries/g1/orig/clip.mp4',
      uploadId,
      2,
      makeStream([Buffer.from('world')]),
    );

    expect(part1.etag).toBe('"etag-part-1"');
    expect(part2.etag).toBe('"etag-part-2"');

    await expect(
      driver.uploadPart('galleries/g1/orig/clip.mp4', uploadId, 0, Buffer.from('x')),
    ).rejects.toThrow(StorageValidationError);
    await expect(
      driver.uploadPart('galleries/g1/orig/clip.mp4', '../bad', 1, Buffer.from('x')),
    ).rejects.toThrow(InvalidStorageKeyError);
    await expect(
      driver.uploadPart('galleries/g1/orig/clip.mp4', uploadId, 1, Buffer.alloc(2048)),
    ).rejects.toThrow(StorageValidationError);
    await expect(
      driver.uploadPart('galleries/g1/orig/fail-part.mp4', uploadId, 1, Buffer.from('x')),
    ).rejects.toThrow(/500/);

    await driver.completeMultipartUpload('galleries/g1/orig/clip.mp4', uploadId, [
      { partNumber: 2, etag: part2.etag },
      { partNumber: 1, etag: part1.etag },
    ]);

    const completeCall = calls.find((c) => c.method === 'POST' && c.url.includes('uploadId=s3-'));
    expect(completeCall?.bodyText).toContain('<PartNumber>1</PartNumber>');
    expect(completeCall?.bodyText).toContain('<PartNumber>2</PartNumber>');
    expect(completeCall?.bodyText.indexOf('<PartNumber>1</PartNumber>')).toBeLessThan(
      completeCall?.bodyText.indexOf('<PartNumber>2</PartNumber>') ?? 0,
    );

    await expect(
      driver.completeMultipartUpload('galleries/g1/orig/clip.mp4', uploadId, []),
    ).rejects.toThrow(StorageValidationError);
    await expect(
      driver.completeMultipartUpload('galleries/g1/orig/clip.mp4', 'xml-err-id', [
        { partNumber: 1, etag: 'e1' },
      ]),
    ).rejects.toThrow(/XML error/);
    await expect(
      driver.completeMultipartUpload('galleries/g1/orig/clip.mp4', 'http-err-id', [
        { partNumber: 1, etag: 'e1' },
      ]),
    ).rejects.toThrow(/500/);

    await expect(
      driver.abortMultipartUpload('galleries/g1/orig/clip.mp4', 'abort-id-1'),
    ).resolves.toBeUndefined();
    await expect(
      driver.abortMultipartUpload('galleries/g1/orig/clip.mp4', 'missing-abort'),
    ).resolves.toBeUndefined();
    await expect(
      driver.abortMultipartUpload('galleries/g1/orig/clip.mp4', 'fail-abort'),
    ).rejects.toThrow(/500/);
  });

  it('AC-2: S3 deletePrefix paginates ListObjectsV2 + DeleteObjects with Content-MD5 and validates prefixes/errors', async () => {
    const requests: { method: string; url: string; bodyText: string; headers: Headers }[] = [];
    let listCallCount = 0;

    const fetchMock = vi.fn((input: string | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      const bodyText =
        init?.body instanceof Uint8Array
          ? Buffer.from(init.body).toString('utf8')
          : typeof init?.body === 'string'
            ? init.body
            : '';
      requests.push({ method, url, bodyText, headers });

      if (method === 'GET' && url.includes('prefix=galleries%2Flist-fail%2F')) {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      if (method === 'GET' && url.includes('prefix=galleries%2Fempty%2F')) {
        return Promise.resolve(
          new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>', {
            status: 200,
          }),
        );
      }
      if (method === 'GET' && url.includes('prefix=galleries%2Fdel-xml-err%2F')) {
        return Promise.resolve(
          new Response(
            '<ListBucketResult><Contents><Key>galleries/del-xml-err/a.jpg</Key></Contents></ListBucketResult>',
            { status: 200 },
          ),
        );
      }
      if (method === 'GET' && url.includes('prefix=galleries%2Fdel-http-err%2F')) {
        return Promise.resolve(
          new Response(
            '<ListBucketResult><Contents><Key>galleries/del-http-err/a.jpg</Key></Contents></ListBucketResult>',
            { status: 200 },
          ),
        );
      }
      if (method === 'POST' && bodyText.includes('del-xml-err')) {
        return Promise.resolve(
          new Response('<DeleteResult><Error><Key>a</Key></Error></DeleteResult>', { status: 200 }),
        );
      }
      if (method === 'POST' && bodyText.includes('del-http-err')) {
        return Promise.resolve(new Response(null, { status: 503 }));
      }

      if (method === 'GET' && url.includes('list-type=2')) {
        listCallCount += 1;
        if (listCallCount === 1) {
          return Promise.resolve(
            new Response(
              `<ListBucketResult>
                <IsTruncated>true</IsTruncated>
                <NextContinuationToken>page-2-token</NextContinuationToken>
                <Contents><Key>galleries/g1/orig/a.jpg</Key></Contents>
                <Contents><Key>galleries/g1/web/a.webp</Key></Contents>
              </ListBucketResult>`,
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            `<ListBucketResult>
              <IsTruncated>false</IsTruncated>
              <Contents><Key>galleries/g1/thumb/a.webp</Key></Contents>
            </ListBucketResult>`,
            { status: 200 },
          ),
        );
      }

      if (method === 'POST' && url.includes('?delete=')) {
        return Promise.resolve(new Response('<DeleteResult/>', { status: 200 }));
      }

      return Promise.resolve(new Response(null, { status: 400 }));
    });

    const driver = makeDriver(fetchMock as unknown as typeof fetch);

    const deletedCount = await driver.deletePrefix('galleries/g1/');
    expect(deletedCount).toBe(3);

    const deleteCalls = requests.filter((r) => r.method === 'POST' && r.url.includes('?delete='));
    expect(deleteCalls).toHaveLength(2);
    expect(deleteCalls[0]?.headers.get('content-md5')).toBeTruthy();
    expect(deleteCalls[0]?.bodyText).toContain('<Key>galleries/g1/orig/a.jpg</Key>');
    expect(deleteCalls[1]?.bodyText).toContain('<Key>galleries/g1/thumb/a.webp</Key>');

    expect(await driver.deletePrefix('galleries/empty/')).toBe(0);
    await expect(driver.deletePrefix('galleries/list-fail/')).rejects.toThrow(/500/);
    await expect(driver.deletePrefix('galleries/del-xml-err/')).rejects.toThrow(/XML error/);
    await expect(driver.deletePrefix('galleries/del-http-err/')).rejects.toThrow(/503/);

    for (const badPrefix of [
      '',
      'a'.repeat(256) + '/',
      'galleries/',
      'galleries/no-trailing-slash',
      'galleries/../escape/',
      'galleries/.hidden/',
      'galleries/bad$char/',
      'contracts/2026/',
    ]) {
      expect(() => validateStoragePrefix(badPrefix, GALLERY_TEST_POLICY)).toThrow(
        InvalidStorageKeyError,
      );
      await expect(driver.deletePrefix(badPrefix)).rejects.toThrow(InvalidStorageKeyError);
    }
  });
});
