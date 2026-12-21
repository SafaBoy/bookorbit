import { bigint, index, integer, pgTable, serial, timestamp, varchar } from 'drizzle-orm/pg-core';

import { users } from './auth';
import { bookFiles, books } from './books';

export const conversionJobs = pgTable(
  'conversion_jobs',
  {
    id: serial('id').primaryKey(),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    sourceFileId: integer('source_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetFormat: varchar('target_format', { length: 20 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('queued'),
    outputPath: varchar('output_path', { length: 4096 }),
    outputSizeBytes: bigint('output_size_bytes', { mode: 'number' }),
    errorMessage: varchar('error_message', { length: 2000 }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('conversion_jobs_book_id_idx').on(t.bookId),
    index('conversion_jobs_user_id_idx').on(t.userId),
    index('conversion_jobs_status_created_at_idx').on(t.status, t.createdAt),
  ],
);

export type ConversionJobRow = typeof conversionJobs.$inferSelect;
