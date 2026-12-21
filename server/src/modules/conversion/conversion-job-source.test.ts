import { JOB_LIST_MAX_LIMIT } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import type { ConversionJobRow } from '../../db/schema';
import { JobSourceRegistry } from '../jobs/job-source.registry';
import { ConversionJobSource, type ConversionJobSourceRow } from './conversion-job-source';

function user(id: number, isSuperuser = false): RequestUser {
  return { id, active: true, isSuperuser, permissions: [] } as unknown as RequestUser;
}

const owner = user(7);
const admin = user(1, true);
const CREATED = new Date('2026-12-21T10:00:00.000Z');
const FINISHED = new Date('2026-12-21T10:05:00.000Z');

type ListedJob = ConversionJobRow & { bookTitle: string; libraryId: number | null; requesterName: string | null };

function job(change: Partial<ListedJob> = {}): ListedJob {
  return {
    id: 11,
    bookId: 10,
    sourceFileId: 100,
    userId: owner.id,
    targetFormat: 'epub',
    status: 'queued',
    outputPath: null,
    outputSizeBytes: null,
    errorMessage: null,
    startedAt: null,
    finishedAt: null,
    createdAt: CREATED,
    updatedAt: CREATED,
    bookTitle: 'Dune',
    libraryId: 2,
    requesterName: 'Sam Whitfield',
    ...change,
  };
}

function makeSource() {
  const registry = new JobSourceRegistry();
  const jobs = {
    listForJobSource: vi.fn((): Promise<ListedJob[]> => Promise.resolve([])),
    countsForJobSource: vi.fn(() => Promise.resolve({ queue: 3, failed: 1 })),
    findById: vi.fn(() => Promise.resolve(job({ finishedAt: FINISHED }))),
  };
  const libraries = { findAccessibleLibraryIds: vi.fn(() => Promise.resolve([2])) };
  const source = new ConversionJobSource(registry, jobs as never, libraries as never);
  source.onModuleInit();
  return { source, registry, jobs, libraries };
}

const viewerOf = (who: RequestUser, all = false) => ({ user: who, access: { own: true, all } });
const query = { view: 'queue' as const, owner: { id: 7, ownerless: false }, cutoffAt: CREATED, after: null, typeIndex: 3, limit: 500 };

async function listed(change: Partial<ListedJob> = {}): Promise<ConversionJobSourceRow> {
  const { source, jobs } = makeSource();
  jobs.listForJobSource.mockResolvedValue([job(change)]);
  const [row] = await source.list(query, viewerOf(owner));
  return row!;
}

function rowOf(change: Partial<ListedJob> = {}): ConversionJobSourceRow {
  const listedJob = job(change);
  return {
    nativeId: String(listedJob.id),
    key: { prefix: [1, listedJob.id], suffix: [CREATED.getTime() * 1000], id: listedJob.id },
    job: listedJob,
    item: {} as never,
  };
}

describe('ConversionJobSource', () => {
  it('registers itself as the format-conversion type', () => {
    const { source, registry } = makeSource();
    expect(registry.get('format-conversion')).toBe(source);
  });

  it("lets every account see its own conversions, and a superuser everyone's", () => {
    const { source } = makeSource();
    expect(source.access(owner)).toEqual({ own: true, all: false });
    expect(source.access(admin)).toEqual({ own: true, all: true });
  });

  it('asks the repository for the view’s statuses, the owner and a clamped limit', async () => {
    const { source, jobs } = makeSource();
    await source.list(query, viewerOf(owner));
    expect(jobs.listForJobSource).toHaveBeenCalledWith({
      ownerId: 7,
      statuses: ['queued', 'running', 'paused'],
      afterId: null,
      limit: JOB_LIST_MAX_LIMIT,
    });
  });

  it('reads the cursor id and the owner filter through', async () => {
    const { source, jobs } = makeSource();
    await source.list({ ...query, owner: null, view: 'failed', after: { prefix: [1], suffix: [], typeIndex: 3, id: '11' } }, viewerOf(owner));
    expect(jobs.listForJobSource).toHaveBeenCalledWith({
      ownerId: null,
      statuses: ['failed'],
      afterId: 11,
      afterTimestamp: FINISHED,
      limit: JOB_LIST_MAX_LIMIT,
    });
  });

  it('maps a stored row to a Jobs-area item', async () => {
    const item = (await listed()).item;
    expect(item).toMatchObject({
      kind: 'epub',
      shape: 'job',
      status: 'queued',
      reason: null,
      requester: { id: 7, name: 'Sam Whitfield' },
      createdAt: CREATED.toISOString(),
      finishedAt: null,
    });
  });

  it('shows a failed job’s error as its reason', async () => {
    expect((await listed({ status: 'failed', errorMessage: 'tool missing' })).item.reason).toBe('tool missing');
  });

  it('dates a running job by when it started and a finished one by when it ended', async () => {
    expect((await listed({ status: 'running', startedAt: FINISHED })).item.startedAt).toBe(FINISHED.toISOString());
    expect((await listed({ status: 'completed', finishedAt: FINISHED })).item.finishedAt).toBe(FINISHED.toISOString());
    expect((await listed({ status: 'failed', finishedAt: null })).item.finishedAt).toBe(CREATED.toISOString());
  });

  it('counts the queue and the failures, never needing a person or pausing', async () => {
    const { source, jobs } = makeSource();
    await expect(source.counts({ owner: null, cutoffAt: CREATED }, viewerOf(admin, true))).resolves.toEqual({
      queue: 3,
      needsYou: 0,
      failed: 1,
      running: 0,
      queued: 3,
      paused: 0,
    });
    expect(jobs.countsForJobSource).toHaveBeenCalledWith(null);
  });

  describe('describe', () => {
    it('names the book and links it for a viewer who can reach its library', async () => {
      const { source } = makeSource();
      const subjects = await source.describe([rowOf()], viewerOf(owner));
      expect(subjects.get('11')).toEqual({ label: 'Dune', byline: null, url: '/book/10', image: null });
    });

    it('hides a book from a library the viewer cannot access', async () => {
      const { source, libraries } = makeSource();
      libraries.findAccessibleLibraryIds.mockResolvedValue([3]);
      const subjects = await source.describe([rowOf({ libraryId: 2 })], viewerOf(admin, true));
      expect(subjects.size).toBe(0);
    });
  });

  it('offers nothing to do, and does nothing', async () => {
    const { source } = makeSource();
    expect(source.actions(rowOf(), viewerOf(owner), Date.now())).toEqual({ actions: [], note: null });
    await expect(source.act('cancel', ['11', 'nope'], viewerOf(owner))).resolves.toEqual([]);
  });
});
