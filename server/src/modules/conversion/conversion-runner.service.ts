import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { unlink } from 'fs/promises';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { ConversionJobRow } from '../../db/schema';
import { JobChangesService } from '../jobs/job-changes.service';
import { ConversionCacheService } from './conversion-cache.service';
import { ConversionFailedError } from './conversion.errors';
import { ConversionJobsRepository } from './conversion-jobs.repository';
import { ConversionWorkerClient } from './conversion-worker.client';

export interface ConversionSource {
  absolutePath: string;
  format: string;
  fileHash: string | null;
  mtimeMs: number;
}

/** The book module's access-checked lookup. Ownership was enforced when the job was queued. */
export interface ConversionBookSource {
  getConversionSource(sourceFileId: number): Promise<ConversionSource | null>;
}

export const CONVERSION_BOOK_SOURCE = Symbol('CONVERSION_BOOK_SOURCE');

/**
 * Runs queued conversions one at a time. Jobs come from the queue in this process; at startup any
 * job left running by a crash is put back, then the database queue is drained.
 */
@Injectable()
export class ConversionRunnerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ConversionRunnerService.name);
  private readonly queue: number[] = [];
  private workerRunning = false;
  private stopping = false;

  constructor(
    private readonly jobs: ConversionJobsRepository,
    private readonly worker: ConversionWorkerClient,
    private readonly cache: ConversionCacheService,
    @Inject(CONVERSION_BOOK_SOURCE) private readonly books: ConversionBookSource,
    private readonly jobChanges: JobChangesService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const recovered = await this.jobs.resetRunning();
    if (recovered > 0) {
      this.logger.warn(`[conversion.run] [start] recovered=${recovered} - interrupted conversions requeued`);
    }
    void this.drain();
  }

  onModuleDestroy(): void {
    this.stopping = true;
  }

  enqueue(jobId: number): void {
    this.queue.push(jobId);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.workerRunning) return;
    this.workerRunning = true;
    try {
      while (!this.stopping) {
        const hinted = this.queue.shift();
        const job = hinted === undefined ? await this.jobs.claimNextQueued() : await this.jobs.findById(hinted);
        if (!job) break;
        if (job.status !== 'queued') continue;
        await this.process(job);
      }
    } finally {
      this.workerRunning = false;
    }
  }

  private async process(job: ConversionJobRow): Promise<void> {
    const event = 'conversion.run';
    const startedAt = Date.now();
    let tmpPath: string | null = null;
    this.logger.log(`[${event}] [start] jobId=${job.id} bookId=${job.bookId} targetFormat=${job.targetFormat} - conversion started`);
    try {
      const source = await this.books.getConversionSource(job.sourceFileId);
      if (!source) throw new ConversionFailedError('Source file not found');
      const cachePath = this.cache.cachePathFor(
        job.bookId,
        { fileId: job.sourceFileId, fileHash: source.fileHash, mtimeMs: source.mtimeMs },
        job.targetFormat,
      );
      let output = await this.cache.find(cachePath);
      if (!output) {
        tmpPath = `${cachePath}.tmp-${job.id}`;
        const converted = await this.worker.convert({
          jobId: job.id,
          sourcePath: source.absolutePath,
          sourceFormat: source.format,
          targetFormat: job.targetFormat,
          outputPath: tmpPath,
        });
        output = await this.cache.finalize(converted.outputPath, cachePath);
      }
      await this.jobs.markCompleted(job.id, { outputPath: output.path, outputSizeBytes: output.sizeBytes });
      this.jobChanges.notify({ type: 'format-conversion', ownerId: job.userId, state: true });
      this.logger.log(`[${event}] [end] jobId=${job.id} bookId=${job.bookId} durationMs=${Date.now() - startedAt} - conversion completed`);
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      await this.jobs.markFailed(job.id, message).catch(() => undefined);
      this.jobChanges.notify({ type: 'format-conversion', ownerId: job.userId, state: true });
      this.logger.error(
        `[${event}] [fail] jobId=${job.id} bookId=${job.bookId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - conversion failed`,
      );
    } finally {
      if (tmpPath) await unlink(tmpPath).catch(() => undefined);
    }
  }
}
