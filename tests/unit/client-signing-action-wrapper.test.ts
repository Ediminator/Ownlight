import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

const mockHeadersMap = new Map<string, string>();
vi.mock('next/headers', () => ({
  headers: () =>
    Promise.resolve({
      get: (k: string) => mockHeadersMap.get(k.toLowerCase()) ?? null,
    }),
}));

const mockSignContractByToken = vi.fn<(...args: unknown[]) => Promise<unknown>>();
vi.mock('@/server/contracts/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/contracts/service')>();
  return {
    ...actual,
    signContractByToken: (...args: unknown[]): Promise<unknown> => mockSignContractByToken(...args),
  };
});

import { signContractAction } from '@/server/contracts/actions';

describe('TASK-0070: signContractAction Server Action Boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHeadersMap.clear();
  });

  it('I1-S05 / I1-S02: accepts only single rawInput argument (no DbClient parameter) and falls back to unknown IP when proxy headers are absent', async () => {
    // I1-S05: Public Next.js Server Action signature must accept exactly 1 parameter (rawInput)
    expect(signContractAction.length).toBe(1);

    mockSignContractByToken.mockResolvedValueOnce({
      success: true,
      data: {
        contractId: 'ctr-1',
        status: 'signed',
        clientSignedAt: new Date().toISOString(),
        studioSignedAt: new Date().toISOString(),
        pdfAvailable: true,
      },
    });

    const samplePayload = {
      token: 'sample-ref-1234',
      signerName: 'Emma Watson',
      signerEmail: 'emma@example.com',
      signatureType: 'typed',
      signatureData: 'Emma Watson',
      consentConfirmed: true,
    };

    const res = await signContractAction(samplePayload);
    expect(res.success).toBe(true);

    // I1-S02: Absent IP headers pass 'unknown' rather than '127.0.0.1'
    expect(mockSignContractByToken).toHaveBeenCalledTimes(1);
    const [passedInput, passedContext] = mockSignContractByToken.mock.calls[0] as [
      unknown,
      { clientIp: string; userAgent: string | null },
    ];
    expect(passedInput).toEqual(samplePayload);
    expect(passedContext.clientIp).toBe('unknown');
    expect(passedContext.clientIp).not.toBe('127.0.0.1');
  });

  it('I1-S02: forwards resolved proxy client IP and user-agent when present', async () => {
    mockHeadersMap.set('x-forwarded-for', '10.0.0.1, 198.51.100.77');
    mockHeadersMap.set('user-agent', 'Playwright/1.50');

    mockSignContractByToken.mockResolvedValueOnce({
      success: false,
      code: 'NOT_FOUND',
      error: 'Contract not found',
    });

    const res = await signContractAction({ token: 'missing' });
    expect(res.success).toBe(false);
    const [, passedContext] = mockSignContractByToken.mock.calls[0] as [
      unknown,
      { clientIp: string; userAgent: string | null },
    ];
    expect(passedContext.clientIp).toBe('198.51.100.77');
    expect(passedContext.userAgent).toBe('Playwright/1.50');
  });
});
