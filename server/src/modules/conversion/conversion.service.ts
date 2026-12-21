import { BadRequestException, Inject, Injectable, NotFoundException, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  CONVERSION_TARGET_FORMATS,
  conversionTargetsFor,
  isConversionTargetFormat,
  type BookFormatOption,
  type BookFormatsResponse,
  type ConversionJobStatusResponse,
  type ConversionTargetFormat,
} from '@bookorbit/types';
import type { FastifyReply } from 'fastify';
import { stat } from 'fs/promises';
import { basename } from 'path';

import { contentDispositionHeader } from '../../common/utils/content-disposition.utils';
import { sendFileResponse } from '../../common/utils/file-range-response.utils';
import { conversionConfig } from '../../config/config';
import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { resolveBookMimeType } from '../book/book-mime.utils';
import { ConversionCacheService } from './conversion-cache.service';
import { ConversionJobsRepository } from './conversion-jobs.repository';
import { ConversionRunnerService } from './conversion-runner.service';
import { ConversionWorkerClient } from './conversion-worker.client';

const REFLOWABLE_FORMATS = new Set(['epub', 'kepub', 'mobi', 'azw3', 'fb2']);
const SOURCE_PREFERENCE = ['epub', 'mobi', 'azw3', 'fb2', 'pdf'];

interface ConversionFile {
  id: number;
  format: string | null;
  absolutePath: string;
  sizeBytes: number | null;
  fileHash: string | null;
  mtimeMs: number;
  role: string;
}

@Injectable()
export class ConversionService {
  constructor(
    private readonly books: BookService,
    private readonly repository: ConversionJobsRepository,
    private readonly runner: ConversionRunnerService,
    private readonly worker: ConversionWorkerClient,
    private readonly cache: ConversionCacheService,
    @Inject(conversionConfig.KEY) private readonly config: ConfigType<typeof conversionConfig>,
  ) {}

  async formats(bookId: number, user: RequestUser): Promise<BookFormatsResponse> {
    await this.books.assertBookAccess(bookId, user);
    const files = await this.books.listConversionFiles(bookId, user);
    const workerReady = this.worker.isConfigured();

    const options: BookFormatOption[] = CONVERSION_TARGET_FORMATS.filter((target) => this.config.enabledFormats.includes(target)).map((target) => {
      const storedFile = files.find((file) => file.format === target) ?? null;
      const source = storedFile ? null : this.pickSource(files, target);
      return {
        format: target,
        fileId: storedFile?.id ?? null,
        sizeBytes: storedFile?.sizeBytes ?? source?.sizeBytes ?? null,
        stored: storedFile !== null,
        convertible: storedFile === null && workerReady && source !== null,
        lossy: source !== null && source.format === 'pdf' && REFLOWABLE_FORMATS.has(target),
      };
    });
    options.sort((a, b) => Number(b.stored) - Number(a.stored));
    return { options };
  }

  async convert(bookId: number, targetFormat: ConversionTargetFormat, user: RequestUser): Promise<{ jobId: number }> {
    await this.books.assertBookAccess(bookId, user);
    if (!this.worker.isConfigured()) throw new ServiceUnavailableException('Converter unavailable');
    const files = await this.books.listConversionFiles(bookId, user);
    if (files.some((file) => file.format === targetFormat)) throw new BadRequestException('Format is already available');

    const source = this.pickSource(files, targetFormat);
    if (!source?.format) throw new BadRequestException(`Cannot convert to ${targetFormat}`);
    if (source.sizeBytes !== null && source.sizeBytes > this.config.maxSourceBytes) {
      throw new PayloadTooLargeException(`Source file exceeds ${this.config.maxSourceBytes} bytes`);
    }

    const outputPath = this.cache.cachePathFor(bookId, { fileId: source.id, fileHash: source.fileHash, mtimeMs: source.mtimeMs }, targetFormat);
    const cached = await this.cache.find(outputPath);
    const job = await this.repository.create({
      bookId,
      sourceFileId: source.id,
      userId: user.id,
      targetFormat,
      status: cached ? 'completed' : 'queued',
      outputPath: cached?.path ?? null,
      outputSizeBytes: cached?.sizeBytes ?? null,
      finishedAt: cached ? new Date() : null,
    });
    if (!cached) this.runner.enqueue(job.id);
    return { jobId: job.id };
  }

  async status(bookId: number, jobId: number, user: RequestUser): Promise<ConversionJobStatusResponse> {
    await this.books.assertBookAccess(bookId, user);
    const job = await this.repository.findById(jobId);
    if (!job || job.bookId !== bookId) throw new NotFoundException(`Conversion job ${jobId} not found`);
    return {
      id: job.id,
      status: job.status as ConversionJobStatusResponse['status'],
      targetFormat: job.targetFormat as ConversionTargetFormat,
      error: job.errorMessage,
    };
  }

  async download(bookId: number, format: string, user: RequestUser, reply: FastifyReply): Promise<{ jobId: number } | void> {
    await this.books.assertBookAccess(bookId, user);
    if (!isConversionTargetFormat(format)) throw new NotFoundException(`Format ${format} not found`);

    const files = await this.books.listConversionFiles(bookId, user);
    const stored = files.find((file) => file.format === format);
    if (stored) {
      await this.streamFile(reply, stored.id, stored.absolutePath, format);
      return;
    }

    const latest = await this.repository.findLatestForBookAndFormat(bookId, format);
    if (latest?.status === 'completed' && latest.outputPath) {
      const cached = await this.cache.find(latest.outputPath);
      if (cached) {
        await this.streamFile(reply, latest.id, cached.path, format);
        return;
      }
    }
    if (latest?.status === 'running') {
      reply.status(409);
      return { jobId: latest.id };
    }
    if (latest?.status === 'queued') {
      reply.status(202);
      return { jobId: latest.id };
    }

    if (!this.worker.isConfigured()) throw new ServiceUnavailableException('Converter unavailable');
    const source = this.pickSource(files, format);
    if (!source?.format) throw new NotFoundException(`Format ${format} not found`);
    if (source.sizeBytes !== null && source.sizeBytes > this.config.maxSourceBytes) {
      throw new PayloadTooLargeException(`Source file exceeds ${this.config.maxSourceBytes} bytes`);
    }
    const job = await this.repository.create({
      bookId,
      sourceFileId: source.id,
      userId: user.id,
      targetFormat: format,
      status: 'queued',
    });
    this.runner.enqueue(job.id);
    reply.status(202);
    return { jobId: job.id };
  }

  private pickSource(files: ConversionFile[], target: ConversionTargetFormat): ConversionFile | null {
    const candidates = files.filter((file) => file.format !== null && conversionTargetsFor(file.format).includes(target));
    candidates.sort((a, b) => SOURCE_PREFERENCE.indexOf(a.format ?? '') - SOURCE_PREFERENCE.indexOf(b.format ?? ''));
    return candidates[0] ?? null;
  }

  private async streamFile(reply: FastifyReply, id: number, path: string, format: string): Promise<void> {
    const file = await stat(path);
    reply.header('Content-Disposition', contentDispositionHeader('attachment', basename(path), 'download'));
    reply.type(resolveBookMimeType(format));
    sendFileResponse(reply, { id, path, size: file.size, mtimeMs: file.mtimeMs }, {});
  }
}
