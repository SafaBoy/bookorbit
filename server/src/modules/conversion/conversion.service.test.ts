import { BadRequestException, ForbiddenException, NotFoundException, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';

import { ConversionCacheService } from './conversion-cache.service';
import { ConversionJobsRepository } from './conversion-jobs.repository';
import { ConversionRunnerService } from './conversion-runner.service';
import { ConversionService } from './conversion.service';
import { ConversionWorkerClient } from './conversion-worker.client';
import { stat } from 'fs/promises';

import { sendFileResponse } from '../../common/utils/file-range-response.utils';
import type { RequestUser } from '../../common/types/request-user';
import type { BookService } from '../book/book.service';

vi.mock('../../common/utils/file-range-response.utils', () => ({
  sendFileResponse: vi.fn(),
}));

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return { ...actual, stat: vi.fn() };
});

const mockSendFileResponse = vi.mocked(sendFileResponse);

const user = { id: 1, isSuperuser: false } as RequestUser;

const EPUB = {
  id: 11,
  format: 'epub',
  absolutePath: '/books/a.epub',
  sizeBytes: 100,
  fileHash: 'h1',
  mtimeMs: 1000,
  role: 'content',
};
const PDF = {
  id: 12,
  format: 'pdf',
  absolutePath: '/books/a.pdf',
  sizeBytes: 200,
  fileHash: 'h2',
  mtimeMs: 2000,
  role: 'content',
};

function makeConfig(overrides: Record<string, unknown> = {}) {
  return {
    enabledFormats: ['epub', 'pdf', 'mobi', 'azw3', 'kepub'],
    maxSourceBytes: 1000,
    workerUrl: 'http://converter:8788',
    workerToken: 'secret',
    cacheTtlDays: 30,
    cacheMaxBytes: 100000,
    concurrency: 1,
    requestTimeoutMs: 5000,
    outputRoot: '/data/conversions',
    ...overrides,
  };
}

function makeReply() {
  return {
    header: vi.fn().mockReturnThis(),
    type: vi.fn().mockReturnThis(),
    status: vi.fn().mockReturnThis(),
    send: vi.fn(),
  };
}

function setup() {
  const books = {
    assertBookAccess: vi.fn().mockResolvedValue({ id: 9, title: 'Dune' }),
    listConversionFiles: vi.fn().mockResolvedValue([EPUB]),
  };
  const repository = {
    create: vi.fn().mockResolvedValue({ id: 42 }),
    findById: vi.fn(),
    findLatestForBookAndFormat: vi.fn().mockResolvedValue(null),
  };
  const runner = { enqueue: vi.fn() };
  const worker = {
    isConfigured: vi.fn().mockReturnValue(true),
    convert: vi.fn().mockResolvedValue({ outputPath: '/tmp/out.epub', sizeBytes: 10 }),
    health: vi.fn(),
  };
  const cache = {
    cachePathFor: vi
      .fn()
      .mockImplementation((bookId: number, source: { fileId: number }, target: string) => `/data/conversions/${bookId}/${source.fileId}-${target}`),
    find: vi.fn().mockResolvedValue(null),
    finalize: vi.fn(),
    pruneExpired: vi.fn(),
    pruneToMaxBytes: vi.fn(),
  };
  const service = new ConversionService(
    books as unknown as BookService,
    repository as unknown as ConversionJobsRepository,
    runner as unknown as ConversionRunnerService,
    worker as unknown as ConversionWorkerClient,
    cache as unknown as ConversionCacheService,
    makeConfig() as never,
  );

  return { service, books, repository, runner, worker, cache };
}

describe('ConversionService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSendFileResponse.mockReset();
    vi.mocked(stat).mockResolvedValue({ size: 123, mtimeMs: 456 } as never);
  });

  describe('formats', () => {
    it('marks a stored EPUB as stored and lists PDF as convertible', async () => {
      const { service } = setup();

      const result = await service.formats(9, user);

      const epub = result.options.find((option) => option.format === 'epub');
      const pdf = result.options.find((option) => option.format === 'pdf');
      expect(epub).toMatchObject({ stored: true, fileId: 11, convertible: false });
      expect(pdf).toMatchObject({ stored: false, convertible: true });
    });

    it('marks no option convertible when the worker is not configured', async () => {
      const { service, worker } = setup();
      worker.isConfigured.mockReturnValue(false);

      const result = await service.formats(9, user);

      expect(result.options.every((option) => option.convertible === false)).toBe(true);
    });

    it('marks the PDF to EPUB path as lossy', async () => {
      const { service, books } = setup();
      books.listConversionFiles.mockResolvedValue([PDF]);

      const result = await service.formats(9, user);

      expect(result.options.find((option) => option.format === 'epub')).toMatchObject({ convertible: true, lossy: true });
    });
  });

  describe('convert', () => {
    it('rejects a format that is already stored', async () => {
      const { service } = setup();

      await expect(service.convert(9, 'epub', user)).rejects.toThrow(BadRequestException);
    });

    it('rejects an unsupported source and target pair', async () => {
      const { service, books } = setup();
      books.listConversionFiles.mockResolvedValue([PDF]);

      await expect(service.convert(9, 'mobi', user)).rejects.toThrow(BadRequestException);
    });

    it('rejects a source file over the size cap', async () => {
      const { service, books } = setup();
      books.listConversionFiles.mockResolvedValue([{ ...EPUB, sizeBytes: 5000 }]);

      await expect(service.convert(9, 'pdf', user)).rejects.toThrow(PayloadTooLargeException);
    });

    it('rejects convert when the worker is not configured', async () => {
      const { service, worker } = setup();
      worker.isConfigured.mockReturnValue(false);

      await expect(service.convert(9, 'pdf', user)).rejects.toThrow(ServiceUnavailableException);
    });

    it('creates a completed job on a cache hit without enqueueing', async () => {
      const { service, repository, runner, cache } = setup();
      cache.find.mockResolvedValue({ path: '/data/conversions/9/11-pdf', sizeBytes: 1234 });

      const result = await service.convert(9, 'pdf', user);

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'completed', outputPath: '/data/conversions/9/11-pdf', outputSizeBytes: 1234 }),
      );
      expect(runner.enqueue).not.toHaveBeenCalled();
      expect(result).toEqual({ jobId: 42 });
    });

    it('creates a queued job and enqueues it on a cache miss', async () => {
      const { service, repository, runner } = setup();

      const result = await service.convert(9, 'pdf', user);

      expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'queued', targetFormat: 'pdf', sourceFileId: 11 }));
      expect(runner.enqueue).toHaveBeenCalledWith(42);
      expect(result).toEqual({ jobId: 42 });
    });
  });

  describe('download', () => {
    it('streams a stored file', async () => {
      const { service, repository } = setup();
      const reply = makeReply();

      await service.download(9, 'epub', user, reply as never);

      expect(mockSendFileResponse).toHaveBeenCalledWith(
        reply,
        expect.objectContaining({ id: 11, path: '/books/a.epub', size: 123, mtimeMs: 456 }),
        expect.anything(),
      );
      expect(repository.findLatestForBookAndFormat).not.toHaveBeenCalled();
    });

    it('streams a completed cached conversion', async () => {
      const { service, repository, cache } = setup();
      const reply = makeReply();
      repository.findLatestForBookAndFormat.mockResolvedValue({
        id: 7,
        status: 'completed',
        outputPath: '/data/c.pdf',
        outputSizeBytes: 20,
      });
      cache.find.mockResolvedValue({ path: '/data/c.pdf', sizeBytes: 20 });

      await service.download(9, 'pdf', user, reply as never);

      expect(mockSendFileResponse).toHaveBeenCalledWith(
        reply,
        expect.objectContaining({ path: '/data/c.pdf', size: 123, mtimeMs: 456 }),
        expect.anything(),
      );
    });

    it('answers 409 with the running job id', async () => {
      const { service, repository } = setup();
      const reply = makeReply();
      repository.findLatestForBookAndFormat.mockResolvedValue({ id: 7, status: 'running', outputPath: null });

      const result = await service.download(9, 'pdf', user, reply as never);

      expect(reply.status).toHaveBeenCalledWith(409);
      expect(result).toEqual({ jobId: 7 });
    });

    it('answers 202 for a queued job', async () => {
      const { service, repository } = setup();
      const reply = makeReply();
      repository.findLatestForBookAndFormat.mockResolvedValue({ id: 8, status: 'queued', outputPath: null });

      const result = await service.download(9, 'pdf', user, reply as never);

      expect(reply.status).toHaveBeenCalledWith(202);
      expect(result).toEqual({ jobId: 8 });
    });

    it('queues a conversion when none exists and answers 202', async () => {
      const { service, runner } = setup();
      const reply = makeReply();

      const result = await service.download(9, 'pdf', user, reply as never);

      expect(runner.enqueue).toHaveBeenCalledWith(42);
      expect(result).toEqual({ jobId: 42 });
    });

    it('rejects a download source over the size cap before creating a job', async () => {
      const { service, books, repository } = setup();
      books.listConversionFiles.mockResolvedValue([{ ...EPUB, sizeBytes: 5000 }]);

      await expect(service.download(9, 'pdf', user, makeReply() as never)).rejects.toThrow(PayloadTooLargeException);
      expect(repository.create).not.toHaveBeenCalled();
    });

    it('rejects a download when the worker is not configured', async () => {
      const { service, worker, repository } = setup();
      worker.isConfigured.mockReturnValue(false);

      await expect(service.download(9, 'pdf', user, makeReply() as never)).rejects.toThrow(ServiceUnavailableException);
      expect(repository.create).not.toHaveBeenCalled();
    });

    it('rejects a user without access even when a completed job exists', async () => {
      const { service, books, repository } = setup();
      books.assertBookAccess.mockRejectedValue(new ForbiddenException('denied'));

      await expect(service.download(9, 'pdf', user, makeReply() as never)).rejects.toThrow(ForbiddenException);
      expect(repository.findLatestForBookAndFormat).not.toHaveBeenCalled();
    });

    it('rejects an unknown format', async () => {
      const { service } = setup();

      await expect(service.download(9, 'txt', user, makeReply() as never)).rejects.toThrow(NotFoundException);
    });
  });

  describe('status', () => {
    it('returns the job status for the book', async () => {
      const { service, repository } = setup();
      repository.findById.mockResolvedValue({ id: 5, bookId: 9, status: 'queued', targetFormat: 'pdf', errorMessage: null });

      await expect(service.status(9, 5, user)).resolves.toEqual({ id: 5, status: 'queued', targetFormat: 'pdf', error: null });
    });

    it('hides a job that belongs to another book', async () => {
      const { service, repository } = setup();
      repository.findById.mockResolvedValue({ id: 5, bookId: 10, status: 'queued', targetFormat: 'pdf', errorMessage: null });

      await expect(service.status(9, 5, user)).rejects.toThrow(NotFoundException);
    });
  });
});
