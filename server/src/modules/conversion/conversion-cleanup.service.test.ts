import { Logger } from '@nestjs/common';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConversionCacheService } from './conversion-cache.service';
import { ConversionCleanupService } from './conversion-cleanup.service';
import type { ConversionJobsRepository } from './conversion-jobs.repository';

const DAY_MS = 24 * 60 * 60 * 1000;
const roots: string[] = [];

async function makeService(options: { cacheMaxBytes?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'conversion-cleanup-'));
  roots.push(root);
  const cache = new ConversionCacheService({ outputRoot: root } as never);
  const jobs = { deleteFinishedBefore: vi.fn().mockResolvedValue(2) } as unknown as ConversionJobsRepository;
  const config = { cacheTtlDays: 30, cacheMaxBytes: options.cacheMaxBytes ?? 1024 * 1024, outputRoot: root };
  return { root, cache, jobs, service: new ConversionCleanupService(config as never, cache, jobs) };
}

async function writeAgedFile(path: string, ageDays: number, content: string) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, content);
  const aged = new Date(Date.now() - ageDays * DAY_MS);
  await utimes(path, aged, aged);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('ConversionCleanupService', () => {
  it('prunes expired cache files and finished job rows, then trims to the max size', async () => {
    const { root, cache, jobs, service } = await makeService();
    const oldFile = join(root, '7', 'old.epub');
    const freshFile = join(root, '7', 'fresh.epub');
    await writeAgedFile(oldFile, 40, 'old');
    await writeAgedFile(freshFile, 1, 'fresh');
    const pruneExpired = vi.spyOn(cache, 'pruneExpired');
    const pruneToMaxBytes = vi.spyOn(cache, 'pruneToMaxBytes');

    await service.onApplicationBootstrap();

    await expect(stat(oldFile)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(freshFile)).resolves.toBeDefined();
    expect(jobs.deleteFinishedBefore).toHaveBeenCalledTimes(1);
    const cutoff = pruneExpired.mock.calls[0][0] as Date;
    expect(jobs.deleteFinishedBefore).toHaveBeenCalledWith(cutoff);
    expect(Math.abs(cutoff.getTime() - (Date.now() - 30 * DAY_MS))).toBeLessThan(60_000);
    expect(pruneToMaxBytes).toHaveBeenCalledWith(1024 * 1024);
    expect(pruneExpired.mock.invocationCallOrder[0]).toBeLessThan(pruneToMaxBytes.mock.invocationCallOrder[0]);
  });

  it('logs start and end with the removed counts', async () => {
    const { service } = await makeService();
    const log = vi.spyOn(Logger.prototype, 'log');

    await service.onApplicationBootstrap();

    const messages = log.mock.calls.map(([message]) => String(message));
    expect(messages.some((message) => message.startsWith('[conversion.cleanup] [start]'))).toBe(true);
    expect(messages.some((message) => message.startsWith('[conversion.cleanup] [end]') && message.includes('removedJobs=2'))).toBe(true);
  });

  it('swallows failures so app startup is not blocked', async () => {
    const { jobs, service } = await makeService();
    (jobs.deleteFinishedBefore as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('db down'));
    const warn = vi.spyOn(Logger.prototype, 'warn');

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[conversion.cleanup] [fail]'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('error="db down"'));
  });
});
