import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { ConversionJobsRepository } from './conversion-jobs.repository';

const dialect = new PgDialect();

function renderSql(value: unknown) {
  return dialect.sqlToQuery(value as SQL).sql.replace(/\s+/g, ' ');
}

function queryBuilder<T>(result: T) {
  const builder: Record<string, ReturnType<typeof vi.fn>> & { then?: Promise<T>['then']; getSQL?: () => SQL } = {};
  for (const method of [
    'from',
    'where',
    'orderBy',
    'limit',
    'values',
    'returning',
    'set',
    'innerJoin',
    'leftJoin',
    'groupBy',
    'having',
    'onConflictDoNothing',
  ]) {
    builder[method] = vi.fn(() => builder);
  }
  builder.getSQL = () => sql`select 1`;
  builder.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return builder;
}

function mockDb(options: { selectResults?: unknown[]; insertResults?: unknown[]; updateResults?: unknown[]; deleteResults?: unknown[] } = {}) {
  const selectResults = [...(options.selectResults ?? [])];
  const insertResults = [...(options.insertResults ?? [])];
  const updateResults = [...(options.updateResults ?? [])];
  const deleteResults = [...(options.deleteResults ?? [])];

  return {
    select: vi.fn(() => queryBuilder(selectResults.shift() ?? [])),
    insert: vi.fn(() => queryBuilder(insertResults.shift() ?? [])),
    update: vi.fn(() => queryBuilder(updateResults.shift() ?? [])),
    delete: vi.fn(() => queryBuilder(deleteResults.shift() ?? [])),
  };
}

describe('ConversionJobsRepository', () => {
  it('creates a queued job and finds it by id', async () => {
    const row = { id: 1, bookId: 7, sourceFileId: 3, userId: 2, targetFormat: 'epub', status: 'queued' };
    const db = mockDb({ insertResults: [[row]], selectResults: [[row]] });
    const repo = new ConversionJobsRepository(db as never);

    const created = await repo.create({ bookId: 7, sourceFileId: 3, userId: 2, targetFormat: 'epub' });

    expect(created).toBe(row);
    expect(db.insert.mock.results[0]!.value.values).toHaveBeenCalledWith({
      bookId: 7,
      sourceFileId: 3,
      userId: 2,
      targetFormat: 'epub',
    });
    expect(await repo.findById(1)).toBe(row);
  });

  it('claims the oldest queued job atomically and then the next one', async () => {
    const first = { id: 1, status: 'running' };
    const second = { id: 2, status: 'running' };
    const db = mockDb({ updateResults: [[first], [second]] });
    const repo = new ConversionJobsRepository(db as never);

    expect(await repo.claimNextQueued()).toBe(first);
    const builder = db.update.mock.results[0]!.value;
    expect(builder.set).toHaveBeenCalledWith({ status: 'running', startedAt: expect.anything() });
    expect(renderSql(builder.where.mock.calls[0]![0])).toContain('FOR UPDATE SKIP LOCKED');
    expect(renderSql(builder.where.mock.calls[0]![0])).toContain("status = 'queued'");

    expect(await repo.claimNextQueued()).toBe(second);
    expect(await repo.claimNextQueued()).toBeNull();
  });

  it('stores the output path and size when a job completes', async () => {
    const db = mockDb({ updateResults: [undefined] });
    const repo = new ConversionJobsRepository(db as never);

    await repo.markCompleted(4, { outputPath: '/data/conversions/4.epub', outputSizeBytes: 1234 });

    expect(db.update.mock.results[0]!.value.set.mock.calls[0]![0]).toMatchObject({
      status: 'completed',
      outputPath: '/data/conversions/4.epub',
      outputSizeBytes: 1234,
    });
  });

  it('truncates an oversized failure message to the column limit', async () => {
    const db = mockDb({ updateResults: [undefined] });
    const repo = new ConversionJobsRepository(db as never);

    await repo.markFailed(5, 'x'.repeat(5000));

    const values = db.update.mock.results[0]!.value.set.mock.calls[0]![0];
    expect(values.status).toBe('failed');
    expect(values.errorMessage).toHaveLength(2000);
  });

  it('moves running jobs back to queued and reports how many', async () => {
    const db = mockDb({ updateResults: [{ rowCount: 3 }] });
    const repo = new ConversionJobsRepository(db as never);

    expect(await repo.resetRunning()).toBe(3);
    expect(db.update.mock.results[0]!.value.set.mock.calls[0]![0]).toMatchObject({ status: 'queued', startedAt: null });
  });

  it('deletes finished jobs older than the cutoff and reports how many', async () => {
    const db = mockDb({ deleteResults: [{ rowCount: 2 }] });
    const repo = new ConversionJobsRepository(db as never);

    expect(await repo.deleteFinishedBefore(new Date('2026-01-01T00:00:00Z'))).toBe(2);
    const whereSql = renderSql(db.delete.mock.results[0]!.value.where.mock.calls[0]![0]);
    expect(whereSql).toContain('finished_at');
    expect(whereSql).toContain('"status" in');
  });

  it('lists jobs for the job source with the book title, filtered by owner', async () => {
    const rows = [{ id: 5, bookTitle: 'Dune' }];
    const db = mockDb({ selectResults: [rows, []] });
    const repo = new ConversionJobsRepository(db as never);

    expect(await repo.listForJobSource({ ownerId: 2, statuses: null, afterId: null, limit: 50 })).toBe(rows);
    const builder = db.select.mock.results[0]!.value;
    expect(builder.leftJoin).toHaveBeenCalled();
    expect(renderSql(builder.where.mock.calls[0]![0])).toContain('user_id');

    await repo.listForJobSource({ ownerId: null, statuses: ['failed'], afterId: 4, limit: 10 });
    const scopedSql = renderSql(db.select.mock.results[1]!.value.where.mock.calls[0]![0]);
    expect(scopedSql).not.toContain('user_id');
    expect(scopedSql).toContain('"status" in');
    expect(scopedSql).toContain('"id" >');

    await repo.listForJobSource({ ownerId: null, statuses: ['failed'], afterId: 4, afterTimestamp: new Date('2026-12-21T10:05:00Z'), limit: 10 });
    const keysetSql = renderSql(db.select.mock.results[2]!.value.where.mock.calls[0]![0]);
    expect(keysetSql).toContain('coalesce');
    expect(keysetSql).toContain('<');
  });

  it('counts queued and failed jobs for the job source', async () => {
    const db = mockDb({ selectResults: [[{ queue: 2, failed: 1 }], []] });
    const repo = new ConversionJobsRepository(db as never);

    expect(await repo.countsForJobSource(null)).toEqual({ queue: 2, failed: 1 });
    expect(await repo.countsForJobSource(2)).toEqual({ queue: 0, failed: 0 });
  });
});
