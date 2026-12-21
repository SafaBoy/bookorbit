import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { conversionConfig } from '../../config/config';
import { ConversionCacheService } from './conversion-cache.service';
import { ConversionJobsRepository } from './conversion-jobs.repository';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ConversionCleanupService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ConversionCleanupService.name);

  constructor(
    @Inject(conversionConfig.KEY) private readonly config: ConfigType<typeof conversionConfig>,
    private readonly cache: ConversionCacheService,
    private readonly jobs: ConversionJobsRepository,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const startedAt = Date.now();
    const event = 'conversion.cleanup';
    this.logger.log(
      `[${event}] [start] ttlDays=${this.config.cacheTtlDays} maxBytes=${this.config.cacheMaxBytes} - conversion cache cleanup started`,
    );
    try {
      const cutoff = new Date(startedAt - this.config.cacheTtlDays * DAY_MS);
      const removedFiles = await this.cache.pruneExpired(cutoff);
      const removedJobs = await this.jobs.deleteFinishedBefore(cutoff);
      const trimmedFiles = await this.cache.pruneToMaxBytes(this.config.cacheMaxBytes);
      this.logger.log(
        `[${event}] [end] removedFiles=${removedFiles + trimmedFiles} removedJobs=${removedJobs} durationMs=${Date.now() - startedAt} - conversion cache cleanup completed`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[${event}] [fail] durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - conversion cache cleanup failed; startup continues`,
      );
    }
  }
}
