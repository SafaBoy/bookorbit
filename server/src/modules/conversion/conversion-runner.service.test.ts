import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import type { ConversionJobRow } from '../../db/schema';
import { ConversionRunnerService, type ConversionBookSource } from './conversion-runner.service';

const CREATED = new Date('2026-12-21T10:00:00.000Z');
const CACHE_PATH = '/data/conversions/10/100-h-epub.epub';

function job(change: Partial<ConversionJobRow> = {}): ConversionJobRow {
  return {
    id: 1,
    bookId: 10,
    sourceFileId: 100,
    userId: 7,
    targetFormat: 'epub',
    status: 'queued',
    outputPath: null,
    outputSizeBytes: null,
    errorMessage: null,
    startedAt: null,
    finishedAt: null,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...change,
  };
}

function makeRunner() {
  const jobs = {
    resetRunning: vi.fn(() => Promise.resolve(0)),
    claimNextQueued: vi.fn((): Promise<ConversionJobRow | null> => Promise.resolve(null)),
    findById: vi.fn((id: number): Promise<ConversionJobRow | null> => Promise.resolve(job({ id }))),
    markCompleted: vi.fn(() => Promise.resolve()),
    markFailed: vi.fn(() => Promise.resolve()),
  };
  const worker = {
    convert: vi.fn((input: { outputPath: string }): Promise<{ outputPath: string; sizeBytes: number }> =>
      Promise.resolve({ outputPath: input.outputPath, sizeBytes: 5 }),
    ),
  };
  const cache = {
    cachePathFor: vi.fn(() => CACHE_PATH),
    find: vi.fn((): Promise<{ path: string; sizeBytes: number } | null> => Promise.resolve(null)),
    finalize: vi.fn((_tmp: string, target: string): Promise<{ path: string; sizeBytes: number }> => Promise.resolve({ path: target, sizeBytes: 42 })),
  };
  const books: ConversionBookSource = {
    getConversionSource: vi.fn(() => Promise.resolve({ absolutePath: '/books/a.epub', format: 'epub', fileHash: 'h', mtimeMs: 1 })),
  };
  const changes = { notify: vi.fn() };
  const runner = new ConversionRunnerService(jobs as never, worker as never, cache as never, books, changes as never);
  return { runner, jobs, worker, cache, books, changes };
}

describe('ConversionRunnerService', () => {
  it('recovers interrupted jobs on bootstrap and then drains what was queued', async () => {
    const { runner, jobs } = makeRunner();
    jobs.claimNextQueued.mockResolvedValueOnce(job()).mockResolvedValueOnce(null);

    await runner.onApplicationBootstrap();

    expect(jobs.resetRunning).toHaveBeenCalledTimes(1);
    expect(jobs.resetRunning.mock.invocationCallOrder[0]).toBeLessThan(jobs.claimNextQueued.mock.invocationCallOrder[0]!);
    await vi.waitFor(() => expect(jobs.markCompleted).toHaveBeenCalledTimes(1));
  });

  it('completes from the cache without calling the worker', async () => {
    const { runner, jobs, cache, worker } = makeRunner();
    cache.find.mockResolvedValue({ path: CACHE_PATH, sizeBytes: 42 });

    runner.enqueue(1);

    await vi.waitFor(() => expect(jobs.markCompleted).toHaveBeenCalledWith(1, { outputPath: CACHE_PATH, outputSizeBytes: 42 }));
    expect(worker.convert).not.toHaveBeenCalled();
  });

  it('marks a converted job completed with the finalized output and tells the Jobs area', async () => {
    const { runner, jobs, changes } = makeRunner();

    runner.enqueue(1);

    await vi.waitFor(() => expect(jobs.markCompleted).toHaveBeenCalledWith(1, { outputPath: CACHE_PATH, outputSizeBytes: 42 }));
    expect(changes.notify).toHaveBeenCalledWith({ type: 'format-conversion', ownerId: 7, state: true });
  });

  it('marks a failed conversion failed with a sanitized message', async () => {
    const { runner, jobs, worker, changes } = makeRunner();
    worker.convert.mockRejectedValue(new Error('disk "full"\nretry'));

    runner.enqueue(1);

    await vi.waitFor(() => expect(jobs.markFailed).toHaveBeenCalledWith(1, 'disk \\"full\\" retry'));
    expect(jobs.markCompleted).not.toHaveBeenCalled();
    expect(changes.notify).toHaveBeenCalledWith({ type: 'format-conversion', ownerId: 7, state: true });
  });

  it('removes a partial temp file when the conversion fails', async () => {
    const { runner, jobs, cache, worker } = makeRunner();
    const dir = mkdtempSync(join(tmpdir(), 'conversion-runner-'));
    const cachePath = join(dir, 'out.epub');
    cache.cachePathFor.mockReturnValue(cachePath);
    worker.convert.mockImplementation((input: { outputPath: string }) => {
      writeFileSync(input.outputPath, 'partial');
      return Promise.reject(new Error('worker died'));
    });

    runner.enqueue(1);

    await vi.waitFor(() => expect(jobs.markFailed).toHaveBeenCalled());
    expect(existsSync(`${cachePath}.tmp-1`)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  it('never runs two conversions at once', async () => {
    const { runner, jobs, worker } = makeRunner();
    let release!: (value: { outputPath: string; sizeBytes: number }) => void;
    worker.convert.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    runner.enqueue(1);
    runner.enqueue(2);

    await vi.waitFor(() => expect(worker.convert).toHaveBeenCalledTimes(1));
    expect(jobs.markCompleted).not.toHaveBeenCalled();

    release({ outputPath: 'tmp', sizeBytes: 1 });
    await vi.waitFor(() => expect(jobs.markCompleted).toHaveBeenCalledTimes(2));
    expect(worker.convert).toHaveBeenCalledTimes(2);
  });

  it('sends two jobs for the same book to the same valid cache file', async () => {
    const { runner, jobs, cache } = makeRunner();
    let cached: { path: string; sizeBytes: number } | null = null;
    cache.find.mockImplementation(() => Promise.resolve(cached));
    cache.finalize.mockImplementation((_tmp: string, target: string) => {
      cached = { path: target, sizeBytes: 9 };
      return Promise.resolve(cached);
    });

    runner.enqueue(1);
    runner.enqueue(2);

    await vi.waitFor(() => expect(jobs.markCompleted).toHaveBeenCalledTimes(2));
    const [[firstId, first], [secondId, second]] = jobs.markCompleted.mock.calls;
    expect(firstId).toBe(1);
    expect(secondId).toBe(2);
    expect(first.outputPath).toBe(CACHE_PATH);
    expect(second.outputPath).toBe(CACHE_PATH);
  });
});
