import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ConversionCacheService } from './conversion-cache.service';

const roots: string[] = [];

async function makeCache() {
  const root = await mkdtemp(join(tmpdir(), 'conversion-cache-'));
  roots.push(root);
  return { root, cache: new ConversionCacheService({ outputRoot: root } as never) };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('ConversionCacheService', () => {
  it('builds a per-book, per-source cache path with the target extension', async () => {
    const { root, cache } = await makeCache();

    expect(cache.cachePathFor(7, { fileId: 3, fileHash: 'abc', mtimeMs: 1 }, 'pdf')).toBe(join(root, '7', '3-abc-pdf.pdf'));
    expect(cache.cachePathFor(7, { fileId: 3, fileHash: 'abc', mtimeMs: 1 }, 'kepub')).toMatch(/\.epub$/);
  });

  it('finds only non-empty cached files', async () => {
    const { root, cache } = await makeCache();
    const path = join(root, '7', '3-abc-pdf.pdf');
    await mkdir(join(root, '7'), { recursive: true });

    await expect(cache.find(path)).resolves.toBeNull();

    await writeFile(path, '');
    await expect(cache.find(path)).resolves.toBeNull();

    await writeFile(path, 'hello');
    await expect(cache.find(path)).resolves.toEqual({ path, sizeBytes: 5 });
  });

  it('finalizes a temporary file into the cache atomically', async () => {
    const { root, cache } = await makeCache();
    const tmpPath = join(root, 'incoming.tmp');
    const targetPath = join(root, '7', '3-abc-pdf.pdf');
    await writeFile(tmpPath, 'hello');

    await expect(stat(targetPath)).rejects.toThrow();

    await expect(cache.finalize(tmpPath, targetPath)).resolves.toEqual({ path: targetPath, sizeBytes: 5 });

    await expect(readFile(targetPath, 'utf8')).resolves.toBe('hello');
    await expect(stat(tmpPath)).rejects.toThrow();
  });

  it('prunes files older than the cutoff and keeps newer ones', async () => {
    const { root, cache } = await makeCache();
    const oldPath = join(root, '1', 'old.epub');
    const newPath = join(root, '1', 'new.epub');
    await mkdir(join(root, '1'), { recursive: true });
    await writeFile(oldPath, 'old');
    await writeFile(newPath, 'new');
    await utimes(oldPath, new Date('2020-01-01'), new Date('2020-01-01'));

    await expect(cache.pruneExpired(new Date('2021-01-01'))).resolves.toBe(1);

    await expect(stat(oldPath)).rejects.toThrow();
    await expect(stat(newPath)).resolves.toBeTruthy();
  });

  it('prunes the oldest files until the total size fits the cap', async () => {
    const { root, cache } = await makeCache();
    const files = [
      { path: join(root, '1', 'oldest.epub'), mtime: new Date('2020-01-01') },
      { path: join(root, '1', 'middle.epub'), mtime: new Date('2020-06-01') },
      { path: join(root, '1', 'newest.epub'), mtime: new Date('2020-12-01') },
    ];
    await mkdir(join(root, '1'), { recursive: true });
    for (const file of files) {
      await writeFile(file.path, 'abcd');
      await utimes(file.path, file.mtime, file.mtime);
    }

    await expect(cache.pruneToMaxBytes(10)).resolves.toBe(1);

    await expect(stat(files[0]!.path)).rejects.toThrow();
    await expect(stat(files[1]!.path)).resolves.toBeTruthy();
    await expect(stat(files[2]!.path)).resolves.toBeTruthy();
  });
});
