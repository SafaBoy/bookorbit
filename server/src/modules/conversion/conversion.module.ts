import { Module } from '@nestjs/common';

import { BookModule } from '../book/book.module';
import { BookService } from '../book/book.service';
import { JobsModule } from '../jobs/jobs.module';
import { LibraryModule } from '../library/library.module';
import { ConversionCacheService } from './conversion-cache.service';
import { ConversionCleanupService } from './conversion-cleanup.service';
import { ConversionController } from './conversion.controller';
import { ConversionJobSource } from './conversion-job-source';
import { ConversionJobsRepository } from './conversion-jobs.repository';
import { CONVERSION_BOOK_SOURCE, ConversionRunnerService } from './conversion-runner.service';
import { ConversionService } from './conversion.service';
import { ConversionWorkerClient } from './conversion-worker.client';

@Module({
  imports: [BookModule, JobsModule, LibraryModule],
  controllers: [ConversionController],
  providers: [
    ConversionCacheService,
    ConversionCleanupService,
    ConversionJobsRepository,
    ConversionRunnerService,
    ConversionWorkerClient,
    ConversionService,
    ConversionJobSource,
    { provide: CONVERSION_BOOK_SOURCE, useExisting: BookService },
  ],
})
export class ConversionModule {}
