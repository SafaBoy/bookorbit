import { Injectable, type OnModuleInit } from '@nestjs/common';
import { JOB_LIST_MAX_LIMIT, type JobActionKind, type JobCounts, type JobStatus, type JobSubject, type JobView } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import type { ConversionJobRow } from '../../db/schema';
import type {
  JobAccess,
  JobSource,
  JobViewer,
  SourceActionResult,
  SourceCountQuery,
  SourceItem,
  SourceListQuery,
  SourceRow,
} from '../jobs/job-source';
import type { JobKey } from '../jobs/job-keyset';
import { JobSourceRegistry } from '../jobs/job-source.registry';
import { LibraryService } from '../library/library.service';
import { ConversionJobsRepository } from './conversion-jobs.repository';

/** Failed conversions stay in Failed this long; nothing retries them, so after that they are history. */
export const CONVERSION_FAILED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const STATUSES = new Set<string>(['queued', 'running', 'completed', 'failed', 'cancelled']);

/** A conversion never waits on a person and never pauses, so those views hold nothing. */
const STATUSES_BY_VIEW: Record<JobView, string[]> = {
  queue: ['queued', 'running', 'paused'],
  'needs-you': [],
  failed: ['failed'],
  history: ['completed', 'cancelled'],
};

export interface ConversionJobSourceRow extends SourceRow {
  job: ConversionJobRow & { bookTitle: string; libraryId: number | null; requesterName: string | null };
}

function status(row: Pick<ConversionJobRow, 'status'>): JobStatus {
  return STATUSES.has(row.status) ? (row.status as JobStatus) : 'failed';
}

function microseconds(date: Date): number {
  return date.getTime() * 1000;
}

function numericId(id: string | number | undefined): number | null {
  if (id === undefined) return null;
  const text = String(id);
  return /^[1-9]\d{0,9}$/.test(text) ? Number(text) : null;
}

/** Conversions in the Jobs area. One in-memory worker runs them oldest first; nothing can be acted on here. */
@Injectable()
export class ConversionJobSource implements JobSource<ConversionJobSourceRow>, OnModuleInit {
  readonly type = 'format-conversion' as const;
  readonly failedWindowMs = CONVERSION_FAILED_WINDOW_MS;

  constructor(
    private readonly registry: JobSourceRegistry,
    private readonly jobs: ConversionJobsRepository,
    private readonly libraries: LibraryService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  access(user: RequestUser): JobAccess {
    return { own: true, all: user.isSuperuser };
  }

  async list(query: SourceListQuery): Promise<ConversionJobSourceRow[]> {
    const statuses = STATUSES_BY_VIEW[query.view];
    if (statuses.length === 0) return [];
    const afterId = numericId(query.after?.id);
    let afterTimestamp: Date | null = null;
    if (afterId !== null && query.view !== 'queue') {
      const afterRow = await this.jobs.findById(afterId);
      afterTimestamp = afterRow ? (afterRow.finishedAt ?? afterRow.createdAt) : null;
    }
    const rows = await this.jobs.listForJobSource({
      ownerId: query.owner?.id ?? null,
      statuses,
      afterId,
      ...(afterTimestamp !== null ? { afterTimestamp } : {}),
      limit: Math.min(query.limit, JOB_LIST_MAX_LIMIT),
    });
    return rows.map((job) => ({ nativeId: String(job.id), key: this.keyFor(query.view, job), job, item: this.item(job) }));
  }

  async counts(query: SourceCountQuery): Promise<JobCounts> {
    const counts = await this.jobs.countsForJobSource(query.owner?.id ?? null);
    return { queue: counts.queue, needsYou: 0, failed: counts.failed, running: 0, queued: counts.queue, paused: 0 };
  }

  /** Names the book each conversion is for, leaving out any the viewer can no longer reach. */
  async describe(rows: ConversionJobSourceRow[], viewer: JobViewer): Promise<Map<string, JobSubject>> {
    const subjects = new Map<string, JobSubject>();
    if (rows.length === 0) return subjects;
    const reachable = new Set(await this.libraries.findAccessibleLibraryIds(viewer.user));
    for (const row of rows) {
      if (row.job.libraryId !== null && !reachable.has(row.job.libraryId)) continue;
      subjects.set(row.nativeId, { label: row.job.bookTitle || null, byline: null, url: `/book/${row.job.bookId}`, image: null });
    }
    return subjects;
  }

  actions(): { actions: JobActionKind[]; note: string | null } {
    return { actions: [], note: null };
  }

  /** A conversion runs to the end or fails; nothing can be done to one from here. */
  act(): Promise<SourceActionResult[]> {
    return Promise.resolve([]);
  }

  private keyFor(view: JobView, job: ConversionJobRow): JobKey {
    if (view === 'queue') return { prefix: [1, job.id], suffix: [microseconds(job.createdAt)], id: job.id };
    return { prefix: [microseconds(job.finishedAt ?? job.createdAt)], suffix: [], id: job.id };
  }

  private item(job: ConversionJobRow & { requesterName: string | null }): SourceItem {
    const mapped = status(job);
    const finished = mapped === 'completed' || mapped === 'failed' || mapped === 'cancelled';
    return {
      kind: job.targetFormat,
      shape: 'job',
      status: mapped,
      reason: mapped === 'failed' ? job.errorMessage : null,
      phase: null,
      done: null,
      total: null,
      percent: null,
      position: null,
      requester: { id: job.userId, name: job.requesterName ?? '' },
      cost: null,
      createdAt: job.createdAt.toISOString(),
      startedAt: mapped === 'running' && job.startedAt ? job.startedAt.toISOString() : null,
      pausedAt: null,
      finishedAt: finished ? (job.finishedAt ?? job.createdAt).toISOString() : null,
      extra: null,
    };
  }
}
