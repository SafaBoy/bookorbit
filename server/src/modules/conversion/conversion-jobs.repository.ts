import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, getTableColumns, gt, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { bookFiles, bookMetadata, conversionJobs, libraryFolders, users, type ConversionJobRow } from '../../db/schema';

const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];
const ERROR_MESSAGE_MAX_LENGTH = 2000;

@Injectable()
export class ConversionJobsRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async create(input: typeof conversionJobs.$inferInsert): Promise<ConversionJobRow> {
    const [row] = await this.db.insert(conversionJobs).values(input).returning();
    return row!;
  }

  async findById(id: number): Promise<ConversionJobRow | null> {
    const [row] = await this.db.select().from(conversionJobs).where(eq(conversionJobs.id, id)).limit(1);
    return row ?? null;
  }

  async findLatestForBookAndFormat(bookId: number, targetFormat: string): Promise<ConversionJobRow | null> {
    const [row] = await this.db
      .select()
      .from(conversionJobs)
      .where(and(eq(conversionJobs.bookId, bookId), eq(conversionJobs.targetFormat, targetFormat)))
      .orderBy(desc(conversionJobs.id))
      .limit(1);
    return row ?? null;
  }

  async claimNextQueued(): Promise<ConversionJobRow | null> {
    const [row] = await this.db
      .update(conversionJobs)
      .set({ status: 'running', startedAt: sql`now()` })
      .where(sql`${conversionJobs.id} = (SELECT id FROM conversion_jobs WHERE status = 'queued' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)`)
      .returning();
    return row ?? null;
  }

  async markCompleted(id: number, outcome: { outputPath: string; outputSizeBytes: number }): Promise<void> {
    await this.db
      .update(conversionJobs)
      .set({
        status: 'completed',
        outputPath: outcome.outputPath,
        outputSizeBytes: outcome.outputSizeBytes,
        finishedAt: sql`now()`,
      })
      .where(eq(conversionJobs.id, id));
  }

  async markFailed(id: number, message: string): Promise<void> {
    await this.db
      .update(conversionJobs)
      .set({ status: 'failed', errorMessage: message.slice(0, ERROR_MESSAGE_MAX_LENGTH), finishedAt: sql`now()` })
      .where(eq(conversionJobs.id, id));
  }

  async resetRunning(): Promise<number> {
    const result = await this.db.update(conversionJobs).set({ status: 'queued', startedAt: null }).where(eq(conversionJobs.status, 'running'));
    return result.rowCount ?? 0;
  }

  async deleteFinishedBefore(cutoff: Date): Promise<number> {
    const result = await this.db
      .delete(conversionJobs)
      .where(and(inArray(conversionJobs.status, TERMINAL_STATUSES), lt(conversionJobs.finishedAt, cutoff)));
    return result.rowCount ?? 0;
  }

  async listForJobSource(input: {
    ownerId: number | null;
    statuses: string[] | null;
    afterId: number | null;
    afterTimestamp?: Date | null;
    limit: number;
  }): Promise<Array<ConversionJobRow & { bookTitle: string; libraryId: number | null; requesterName: string | null }>> {
    const conditions: SQL[] = [];
    if (input.ownerId !== null) conditions.push(eq(conversionJobs.userId, input.ownerId));
    if (input.statuses !== null) conditions.push(inArray(conversionJobs.status, input.statuses));
    const afterTimestamp = input.afterTimestamp ?? null;
    if (afterTimestamp !== null && input.afterId !== null) {
      conditions.push(
        sql`(coalesce(${conversionJobs.finishedAt}, ${conversionJobs.createdAt}), ${conversionJobs.id}) < (${afterTimestamp}, ${input.afterId})`,
      );
    } else if (input.afterId !== null) {
      conditions.push(gt(conversionJobs.id, input.afterId));
    }

    const rows = await this.db
      .select({
        ...getTableColumns(conversionJobs),
        bookTitle: sql<string>`coalesce(${bookMetadata.title}, '')`,
        libraryId: libraryFolders.libraryId,
        requesterName: users.name,
      })
      .from(conversionJobs)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, conversionJobs.bookId))
      .leftJoin(bookFiles, eq(bookFiles.id, conversionJobs.sourceFileId))
      .leftJoin(libraryFolders, eq(libraryFolders.id, bookFiles.libraryFolderId))
      .leftJoin(users, eq(users.id, conversionJobs.userId))
      .where(and(...conditions))
      .orderBy(
        ...(afterTimestamp !== null
          ? [desc(sql`coalesce(${conversionJobs.finishedAt}, ${conversionJobs.createdAt})`), desc(conversionJobs.id)]
          : [asc(conversionJobs.id)]),
      )
      .limit(input.limit);
    return rows;
  }

  async countsForJobSource(ownerId: number | null): Promise<{ queue: number; failed: number }> {
    const [row] = await this.db
      .select({
        queue: sql<number>`count(*) filter (where ${conversionJobs.status} = 'queued')`.mapWith(Number),
        failed: sql<number>`count(*) filter (where ${conversionJobs.status} = 'failed')`.mapWith(Number),
      })
      .from(conversionJobs)
      .where(ownerId === null ? sql`true` : eq(conversionJobs.userId, ownerId));
    return { queue: row?.queue ?? 0, failed: row?.failed ?? 0 };
  }
}
