import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('server-only', () => ({}));
import { JobRegistry, registerDefaultJobs, type WorkerJob } from '@/server/worker/jobs';

describe('TASK-0022: Worker Job Registry Unit Tests', () => {
  it('registers a valid job and retrieves it by ID', () => {
    const registry = new JobRegistry();
    const job: WorkerJob = {
      id: 'test-job',
      intervalMs: 5000,
      run: vi.fn().mockResolvedValue({ success: true }),
    };

    registry.register(job);
    expect(registry.has('test-job')).toBe(true);
    expect(registry.get('test-job')).toBe(job);
    expect(registry.getAll()).toHaveLength(1);
    expect(registry.size).toBe(1);
  });

  it('rejects duplicate job ID registration with descriptive error', () => {
    const registry = new JobRegistry();
    const job1: WorkerJob = {
      id: 'duplicate-id',
      intervalMs: 5000,
      run: vi.fn(),
    };
    const job2: WorkerJob = {
      id: 'duplicate-id',
      intervalMs: 10000,
      run: vi.fn(),
    };

    registry.register(job1);
    expect(() => {
      registry.register(job2);
    }).toThrow(/already registered/i);
  });

  it('validates job schema on registration (id, intervalMs, run)', () => {
    const registry = new JobRegistry();

    expect(() => {
      registry.register({
        id: '',
        intervalMs: 1000,
        run: vi.fn(),
      });
    }).toThrow(/non-empty string/i);

    expect(() => {
      registry.register({
        id: 'bad-interval',
        intervalMs: 0,
        run: vi.fn(),
      });
    }).toThrow(/positive number/i);

    expect(() => {
      registry.register({
        id: 'bad-interval-negative',
        intervalMs: -500,
        run: vi.fn(),
      });
    }).toThrow(/positive number/i);

    expect(() => {
      registry.register({
        id: 'bad-run',
        intervalMs: 1000,
        run: undefined as unknown as WorkerJob['run'],
      });
    }).toThrow(/function/i);
  });

  it('clears all registered jobs', () => {
    const registry = new JobRegistry();
    registry.register({ id: 'job-1', intervalMs: 1000, run: vi.fn() });
    registry.register({ id: 'job-2', intervalMs: 2000, run: vi.fn() });
    expect(registry.size).toBe(2);

    registry.clear();
    expect(registry.size).toBe(0);
    expect(registry.has('job-1')).toBe(false);
    expect(registry.getAll()).toHaveLength(0);
  });

  it('AC-4 / AC-5 / AC-3: registerDefaultJobs registers all 7 built-in jobs including storage-deletion-worker and gallery-derivatives-worker at 15_000 ms', () => {
    const registry = new JobRegistry();
    registerDefaultJobs(registry);

    expect(registry.size).toBe(7);
    expect(registry.has('retention-sweep')).toBe(true);
    expect(registry.has('google-contacts-outbox')).toBe(true);
    expect(registry.has('email-outbox-processor')).toBe(true);
    expect(registry.has('calendar-sync-worker')).toBe(true);
    expect(registry.has('workflow-automations-worker')).toBe(true);
    expect(registry.has('storage-deletion-worker')).toBe(true);
    expect(registry.has('gallery-derivatives-worker')).toBe(true);

    const automationJob = registry.get('workflow-automations-worker');
    expect(automationJob?.intervalMs).toBe(60_000);
    expect(typeof automationJob?.run).toBe('function');

    const deletionJob = registry.get('storage-deletion-worker');
    expect(deletionJob?.intervalMs).toBe(15_000);
    expect(typeof deletionJob?.run).toBe('function');

    const derivativesJob = registry.get('gallery-derivatives-worker');
    expect(derivativesJob?.intervalMs).toBe(15_000);
    expect(typeof derivativesJob?.run).toBe('function');

    // Idempotent when called a second time
    registerDefaultJobs(registry);
    expect(registry.size).toBe(7);
  });

  it('AC-4: storage-deletion-worker run callback forwards db, signal, and logger cleanly', async () => {
    const registry = new JobRegistry();
    registerDefaultJobs(registry);
    const job = registry.get('storage-deletion-worker');
    if (!job) throw new Error('Expected storage-deletion-worker job');

    const abortController = new AbortController();
    abortController.abort();

    const result = await job.run({
      db: {} as never,
      signal: abortController.signal,
      logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
      } as never,
    });

    expect(result).toEqual({
      claimedCount: 0,
      deletedCount: 0,
      notFoundCount: 0,
      failedCount: 0,
      retriedCount: 0,
    });
  });

  it('AC-5: workflow-automations-worker run callback forwards db, signal, and logger cleanly', async () => {
    const registry = new JobRegistry();
    registerDefaultJobs(registry);
    const job = registry.get('workflow-automations-worker');
    if (!job) throw new Error('Expected workflow-automations-worker job');

    const abortController = new AbortController();
    abortController.abort();

    const result = await job.run({
      db: {} as never,
      signal: abortController.signal,
      logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
      } as never,
    });

    expect(result).toEqual({
      reconciledShoots: 0,
      reconciledScheduledCount: 0,
      claimedCount: 0,
      succeededCount: 0,
      skippedCount: 0,
      failedCount: 0,
      retriedCount: 0,
    });
  });

  it('AC-3: gallery-derivatives-worker run callback forwards db, signal, and logger cleanly', async () => {
    const registry = new JobRegistry();
    registerDefaultJobs(registry);
    const job = registry.get('gallery-derivatives-worker');
    if (!job) throw new Error('Expected gallery-derivatives-worker job');

    const abortController = new AbortController();
    abortController.abort();

    const result = await job.run({
      db: {} as never,
      signal: abortController.signal,
      logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
      } as never,
    });

    expect(result).toEqual({
      claimedCount: 0,
      readyCount: 0,
      failedCount: 0,
      retriedCount: 0,
    });
  });

  it('AC-6: docs/operations/worker.md documents all 7 registered worker jobs', () => {
    const workerDocPath = path.resolve(process.cwd(), 'docs/operations/worker.md');
    const content = fs.readFileSync(workerDocPath, 'utf8');

    expect(content).toContain('`retention-sweep`');
    expect(content).toContain('`google-contacts-outbox`');
    expect(content).toContain('`email-outbox-processor`');
    expect(content).toContain('`calendar-sync-worker`');
    expect(content).toContain('`workflow-automations-worker`');
    expect(content).toContain('`storage-deletion-worker`');
    expect(content).toContain('`gallery-derivatives-worker`');
  });
});
