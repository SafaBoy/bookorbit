import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { conversionConfig } from '../../config/config';

const EXTENSIONS: Record<string, string> = {
  epub: '.epub',
  kepub: '.epub',
  pdf: '.pdf',
  mobi: '.mobi',
  azw3: '.azw3',
  fb2: '.fb2',
};

interface CacheEntry {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
}

@Injectable()
export class ConversionCacheService {
  constructor(@Inject(conversionConfig.KEY) private readonly config: ConfigType<typeof conversionConfig>) {}

  cachePathFor(bookId: number, source: { fileId: number; fileHash: string | null; mtimeMs: number }, targetFormat: string): string {
    const sourceKey = source.fileHash ?? `m${Math.round(source.mtimeMs)}`;
    const extension = EXTENSIONS[targetFormat] ?? `.${targetFormat}`;
    return join(this.config.outputRoot, String(bookId), `${source.fileId}-${sourceKey}-${targetFormat}${extension}`);
  }

  async find(path: string): Promise<{ path: string; sizeBytes: number } | null> {
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size <= 0) return null;
      return { path, sizeBytes: info.size };
    } catch {
      return null;
    }
  }

  async finalize(tmpPath: string, targetPath: string): Promise<{ path: string; sizeBytes: number }> {
    await mkdir(dirname(targetPath), { recursive: true });
    await rename(tmpPath, targetPath);
    const info = await stat(targetPath);
    return { path: targetPath, sizeBytes: info.size };
  }

  async pruneExpired(cutoff: Date): Promise<number> {
    let removed = 0;
    for (const entry of await this.walk()) {
      if (entry.mtimeMs >= cutoff.getTime()) continue;
      await unlink(entry.path).catch(() => undefined);
      removed += 1;
    }
    return removed;
  }

  async pruneToMaxBytes(maxBytes: number): Promise<number> {
    const entries = await this.walk();
    let total = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
    let removed = 0;
    for (const entry of entries.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (total <= maxBytes) break;
      await unlink(entry.path).catch(() => undefined);
      total -= entry.sizeBytes;
      removed += 1;
    }
    return removed;
  }

  private async walk(): Promise<CacheEntry[]> {
    const entries: CacheEntry[] = [];
    const visit = async (dir: string): Promise<void> => {
      let children;
      try {
        children = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const child of children) {
        const path = join(dir, child.name);
        if (child.isDirectory()) {
          await visit(path);
        } else if (child.isFile()) {
          const info = await stat(path).catch(() => null);
          if (info) entries.push({ path, sizeBytes: info.size, mtimeMs: info.mtimeMs });
        }
      }
    };
    await visit(this.config.outputRoot);
    return entries;
  }
}
