# On-Demand Format Conversion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Any book can be downloaded in any practical format, converted on demand by a token-authenticated worker container, cached once, with progress visible in the existing Jobs area.

**Architecture:** A new opt-in `converter` worker (Debian slim, Calibre + kepubify, built-in-only Node HTTP server) converts files over a shared volume mount. The server's `conversion` module owns permissions, job rows (`conversion_jobs`), the cache under `data/app/conversions`, the runner queue and a Jobs-area adapter. The book detail download button lists stored and convertible formats and polls job status before downloading.

**Tech Stack:** NestJS 12 + Fastify + Drizzle/PostgreSQL, Vue 3 + Tailwind, Node 24 worker with `ebook-convert`/`kepubify`, Vitest (server/client), `node --test` (worker).

**Spec:** `docs/superpowers/specs/2026-12-21-on-demand-format-conversion-design.md`

## Global Constraints

- Node >= 24, pnpm >= 12. Monorepo layout per `AGENTS.md`.
- No em dashes anywhere in code, comments, strings, docs or commit messages. Use hyphens or rewrite.
- Every conversion route carries `@RequirePermission(Permission.LibraryDownload)` and every query is user-scoped. Ownership checks throw `ForbiddenException`, missing data `NotFoundException`.
- Never hand-write migration SQL: edit the schema file, then `cd server && pnpm db:generate` and `pnpm db:migrate`.
- Structured logs use `[event] [phase] key=value - message` with `sanitizeLogValue()` for any dynamic quoted value.
- Run Prettier and ESLint before each commit (`cd server && npx prettier --write . && npx eslint .`, same in `client/` and `workers/converter/`).
- Conventional commit messages, no `Co-authored-by` trailer.
- Work on a feature branch: `git switch -c feat/on-demand-conversion` before Task 1.

## Review Focus

1. Two users converting the same book at once: both jobs must end on one complete cache file, never a partial one.
2. Worker configured but down or slow: the request must time out and the job must fail with a clear message instead of hanging in `running`.
3. A library mounted outside `/books`: the worker must reject the path with a readable failure instead of converting the wrong file or reading outside its mount.
4. A user who loses library access between enqueue and download: the download must re-check access, never serve the file.
5. Disk full or a 2 GB PDF: the size cap applies before enqueue, worker failures surface, and no temp files are left behind.

---

### Task 1: Shared conversion contract, job type and server config

**Files:**

- Create: `packages/types/src/conversion.ts`
- Modify: `packages/types/src/index.ts` (export the new module)
- Modify: `packages/types/src/jobs.ts` (append `"format-conversion"` to `JOB_TYPES`)
- Modify: `server/src/config/config.ts` (add `conversionConfig` after `readAloudConfig`)
- Test: `server/src/config/config.test.ts`

**Interfaces:**

- Consumes: nothing.
- Produces (from `@bookorbit/types`):
  - `CONVERSION_TARGET_FORMATS = ['epub', 'pdf', 'mobi', 'azw3', 'fb2', 'kepub'] as const` and `type ConversionTargetFormat`.
  - `CONVERSION_SOURCE_TARGETS: Record<string, readonly ConversionTargetFormat[]>` = `{ epub: ['pdf', 'mobi', 'azw3', 'fb2', 'kepub'], pdf: ['epub'], mobi: ['epub'], azw3: ['epub'], fb2: ['epub'] }`.
  - `isConversionTargetFormat(value: string): value is ConversionTargetFormat`.
  - `conversionTargetsFor(sourceFormat: string | null | undefined): ConversionTargetFormat[]` (lowercases, returns `[]` for unknown).
  - `interface BookFormatOption { format: string; fileId: number | null; sizeBytes: number | null; stored: boolean; convertible: boolean; lossy: boolean }`.
  - `interface BookFormatsResponse { options: BookFormatOption[] }`.
  - `interface ConversionJobStatusResponse { id: number; status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'; targetFormat: ConversionTargetFormat; error: string | null }`.
- Produces (server): `conversionConfig = registerAs('conversion', () => ({ workerUrl?: string; workerToken?: string; enabledFormats: ConversionTargetFormat[]; maxSourceBytes: number; cacheTtlDays: number; cacheMaxBytes: number; concurrency: number; requestTimeoutMs: number; outputRoot: string }))`, with defaults: no URL, enabled `['epub', 'pdf', 'mobi', 'azw3', 'fb2', 'kepub']`, 256 MB, 30 days, 20 GB, 1, 120000 ms, `join(resolve(process.env.APP_DATA_PATH ?? '/data'), 'conversions')`.

- [ ] **Step 1: Write the failing config tests**

In `server/src/config/config.test.ts`, add cases: with `CONVERTER_URL`, `CONVERTER_TOKEN`, `CONVERTER_ENABLED_FORMATS="epub,pdf,nope"`, defaults for the rest; and with no converter env, `workerUrl`/`workerToken` are `undefined` and `enabledFormats` equals the default list.

```ts
expect(config.workerUrl).toBe("http://converter:8788");
expect(config.enabledFormats).toEqual(["epub", "pdf"]);
expect(config.cacheTtlDays).toBe(30);
```

- [ ] **Step 2: Run it to see it fail**

Run: `cd server && npx vitest run src/config/config.test.ts`
Expected: FAIL, `conversionConfig` is not exported.

- [ ] **Step 3: Implement**

Create `packages/types/src/conversion.ts` with the constants, the `Record<string, readonly ConversionTargetFormat[]>` matrix, both interfaces and both helpers. Re-export it from `packages/types/src/index.ts`. Append `"format-conversion"` as the last entry of `JOB_TYPES`. Add `conversionConfig` to `config.ts`: trim and strip a trailing slash on the URL, treat an empty token as `undefined`, filter `CONVERTER_ENABLED_FORMATS` through `isConversionTargetFormat` and fall back to the default list when the result is empty, parse numbers with the existing `parsePositiveInteger` helper.

- [ ] **Step 4: Verify**

Run: `pnpm --filter @bookorbit/types build && cd server && npx vitest run src/config/config.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/types server/src/config
git commit -m "feat(conversion): add shared format contract, job type and config"
```

---

### Task 2: conversion_jobs table, migration and repository

**Files:**

- Create: `server/src/db/schema/conversion-jobs.ts`
- Modify: `server/src/db/schema/index.ts` (re-export)
- Create: `server/src/modules/conversion/conversion-jobs.repository.ts`
- Test: `server/src/modules/conversion/conversion-jobs.repository.test.ts`

**Interfaces:**

- Consumes: `books`, `bookFiles`, `users` from the schema barrel.
- Produces:
  - `export const conversionJobs = pgTable('conversion_jobs', { id, bookId, sourceFileId, userId, targetFormat, status, outputPath, outputSizeBytes, errorMessage, startedAt, finishedAt, createdAt, updatedAt })` and `type ConversionJobRow = typeof conversionJobs.$inferSelect`.
  - `ConversionJobsRepository` methods:
    - `create(input: { bookId: number; sourceFileId: number; userId: number; targetFormat: string }): Promise<ConversionJobRow>`
    - `findById(id: number): Promise<ConversionJobRow | null>`
    - `findLatestForBookAndFormat(bookId: number, targetFormat: string): Promise<ConversionJobRow | null>`
    - `claimNextQueued(): Promise<ConversionJobRow | null>`
    - `markCompleted(id: number, outcome: { outputPath: string; outputSizeBytes: number }): Promise<void>`
    - `markFailed(id: number, message: string): Promise<void>`
    - `resetRunning(): Promise<number>`
    - `deleteFinishedBefore(cutoff: Date): Promise<number>`
    - `listForJobSource(input: { ownerId: number | null; status: string | null; afterId: number | null; limit: number }): Promise<Array<ConversionJobRow & { bookTitle: string }>>`
    - `countsForJobSource(ownerId: number | null): Promise<{ queue: number; failed: number }>`

- [ ] **Step 1: Write the schema**

Mirror a neighbouring schema file (imports, column style, `$onUpdateFn`). Columns: `id serial PK`; `bookId` integer FK `books.id` cascade; `sourceFileId` integer FK `book_files.id` cascade; `userId` integer FK `users.id` cascade; `targetFormat varchar(20)` not null; `status varchar(20)` not null default `'queued'`; `outputPath varchar(4096)`; `outputSizeBytes bigint({ mode: 'number' })`; `errorMessage varchar(2000)`; `startedAt`, `finishedAt`, `createdAt` (default now), `updatedAt` (default now, `$onUpdateFn`). Indexes: `book_id`, `user_id`, `(status, created_at)`.

- [ ] **Step 2: Generate and apply the migration**

Run: `cd server && pnpm db:generate`
Expected: a new `server/src/db/migrations/0XXX_conversion_jobs.sql` containing `CREATE TABLE "conversion_jobs"`. Open it and confirm the FKs and indexes are there. Then, with PostgreSQL running (`docker compose -f docker-compose.dev.yml up -d` if needed): `pnpm db:migrate`. Never edit the SQL by hand.

- [ ] **Step 3: Write the failing repository test**

Follow the setup in `server/src/modules/book-duplicates/book-duplicates.repository.test.ts`. Cover: `create` then `findById` returns `status: 'queued'`; `claimNextQueued` returns the oldest queued row and marks it `running` with `startedAt`; a second claim returns the next row, not the same one; `markCompleted` stores path and size; `markFailed` truncates a 5000-char message to 2000; `resetRunning` moves running back to queued; `listForJobSource` joins the book title and filters by owner.

- [ ] **Step 4: Run it to see it fail**

Run: `cd server && npx vitest run src/modules/conversion/conversion-jobs.repository.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 5: Implement the repository**

Use `@Inject(DB)` like neighbouring repositories. `claimNextQueued` must be a single atomic statement, for example `UPDATE conversion_jobs SET status = 'running', started_at = now() WHERE id = (SELECT id FROM conversion_jobs WHERE status = 'queued' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`. `listForJobSource` joins `books` for the title and orders by `id` (the JobSource keyset order for a monotonic id).

- [ ] **Step 6: Verify**

Run: `cd server && npx vitest run src/modules/conversion/conversion-jobs.repository.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add server/src/db server/src/modules/conversion
git commit -m "feat(conversion): add conversion jobs table and repository"
```

---

### Task 3: Converter worker

**Files:**

- Create: `workers/converter/package.json`, `workers/converter/tsconfig.json`, `workers/converter/Dockerfile`
- Create: `workers/converter/src/config.ts`, `paths.ts`, `validation.ts`, `convert.ts`, `server.ts`, `main.ts`
- Test: `workers/converter/test/paths.test.mjs`, `validation.test.mjs`, `server.test.mjs`

**Interfaces:**

- Consumes: `@bookorbit/types` (`conversionTargetsFor`, `isConversionTargetFormat`).
- Produces (HTTP contract used by Task 4):
  - `GET /health` -> `200 { ok: true, tools: { ebookConvert: boolean, kepubify: boolean } }` (no auth).
  - `POST /convert` with `Authorization: Bearer <token>` and `{ jobId: number, sourcePath: string, sourceFormat: string, targetFormat: string, outputPath: string }` -> `200 { outputPath: string, sizeBytes: number }`; `401` bad token, `400` bad body or unsupported pair, `403` path outside the roots, `422` conversion failed, `413` source too large.
  - Env: `CONVERTER_TOKEN` (required), `CONVERTER_BOOKS_ROOT` (default `/books`), `CONVERTER_OUTPUT_ROOT` (default `/data/conversions`), `CONVERTER_MAX_SOURCE_BYTES` (default 268435456), `CONVERTER_REQUEST_TIMEOUT_MS` (default 600000), `PORT` (default 8788).

- [ ] **Step 1: Scaffold the package**

Copy the shape of `workers/read-aloud/package.json` and `tsconfig.json` with name `@bookorbit/converter-worker`, scripts `build`, `start`, `test` (`pnpm build && node --test test/*.test.mjs`), `type-check`. Dependencies: `@bookorbit/types` workspace and `pino`. Dev deps: `@types/node`, `typescript`. `pnpm-workspace.yaml` already covers `workers/*`.

- [ ] **Step 2: Write the failing path tests**

In `test/paths.test.mjs` (imports from `../dist/paths.js`), create a temp root and assert: a file inside resolves; `../outside` throws `PathNotAllowedError`; a symlink inside the root pointing outside throws; an absolute path outside throws.

- [ ] **Step 3: Run them to see them fail**

Run: `cd workers/converter && pnpm build && node --test test/paths.test.mjs`
Expected: FAIL, cannot find module `../dist/paths.js`.

- [ ] **Step 4: Implement `paths.ts` and `config.ts`**

`resolveAllowedPath(root: string, requested: string): string` - `realpath` the root once, `resolve` the request, `realpath` it (or its parent for not-yet-created outputs), and require the result to equal the root or start with `root + sep`. Export `class PathNotAllowedError extends Error`. `loadConfig(env: NodeJS.ProcessEnv)` returns the typed config from the env list above and throws when the token is missing.

- [ ] **Step 5: Verify the path tests pass**

Run: `cd workers/converter && pnpm build && node --test test/paths.test.mjs`
Expected: PASS.

- [ ] **Step 6: Write the failing validation tests**

`test/validation.test.mjs`: `validateConversionPair('pdf', 'epub')` passes; `('epub', 'epub')` and `('pdf', 'mobi')` throw `UnsupportedConversionError`; an output file starting with `PK` is accepted for `epub` and rejected for `pdf`; a `%PDF-` header is accepted for `pdf`; an empty file is rejected.

- [ ] **Step 7: Run them to see them fail, then implement `validation.ts`**

Run: `node --test test/validation.test.mjs` -> FAIL. Implement `validateConversionPair(sourceFormat, targetFormat)` through `conversionTargetsFor`, `validateOutputFile(path, targetFormat)` checking non-empty plus magic bytes (`PK` for `epub`/`kepub`, `%PDF-` for `pdf`), and `class UnsupportedConversionError` / `class ConversionOutputError`. Re-run -> PASS.

- [ ] **Step 8: Implement `convert.ts`**

`convertFile(input: ConvertInput): Promise<{ outputPath: string; sizeBytes: number }>`: stat the source (reject over the size cap with `SourceTooLargeError`), pick the command (`kepubify --outfile <tmp> <source>` for `kepub`, otherwise `ebook-convert <source> <tmp>` with per-target flags such as `--output-profile tablet` only for pdf), `spawn` with an argument array and `shell: false`, enforce the timeout by killing the child, validate the tmp output, then `rename` it onto the final path atomically. Always unlink the tmp file in a `finally`.

- [ ] **Step 9: Write the failing server tests**

`test/server.test.mjs` with `createServer({ config, tools: { ebookConvert: true, kepubify: true }, convert: fakeConvert })`: `GET /health` is 200 and unauthenticated; `POST /convert` without a token is 401; with a wrong token is 401; with the right token and a supported pair returns 200 with the fake result; a path outside the roots returns 403; an unsupported pair returns 400.

- [ ] **Step 10: Run them to see them fail, implement `server.ts` and `main.ts`, then verify**

`createServer(deps): http.Server` using only `node:http`, `node:crypto` (`timingSafeEqual` on equal-length buffers), a 1 MB body limit, and JSON responses. `main.ts` loads config, calls `createServer`, and listens on `PORT`. Run `pnpm build && node --test test/*.test.mjs` -> PASS.

- [ ] **Step 11: Write the Dockerfile**

Multi-stage like `workers/read-aloud/Dockerfile`: builder with pnpm filtered install and `pnpm deploy --prod --legacy`; runtime `node:26-trixie-slim` with `apt-get install -y --no-install-recommends calibre` and `COPY server/bin/kepubify /usr/local/bin/kepubify` (committed in the repo). `ENTRYPOINT ["node", "dist/main.js"]`, `EXPOSE 8788`.

- [ ] **Step 12: Verify the image builds and commit**

Run: `docker build -f workers/converter/Dockerfile -t bookorbit-converter:local .`
Expected: build succeeds; `docker run --rm bookorbit-converter:local ebook-convert --version` prints a version.

```bash
git add workers/converter
git commit -m "feat(conversion): add converter worker"
```

---

### Task 4: Worker client and conversion cache

**Files:**

- Create: `server/src/modules/conversion/conversion.errors.ts`
- Create: `server/src/modules/conversion/conversion-worker.client.ts`
- Create: `server/src/modules/conversion/conversion-cache.service.ts`
- Test: `conversion-worker.client.test.ts`, `conversion-cache.service.test.ts`

**Interfaces:**

- Consumes: `conversionConfig`, the worker HTTP contract from Task 3.
- Produces:
  - Errors: `ConversionWorkerUnavailableError`, `ConversionFailedError`, `ConversionFormatNotSupportedError`, `ConversionSourceTooLargeError`, `ConversionPathNotAllowedError` (all extend `Error`, each with a short `message`).
  - `ConversionWorkerClient`: `isConfigured(): boolean`; `health(): Promise<{ ok: boolean; tools: { ebookConvert: boolean; kepubify: boolean } }>`; `convert(input: { jobId: number; sourcePath: string; sourceFormat: string; targetFormat: string; outputPath: string }): Promise<{ outputPath: string; sizeBytes: number }>`.
  - `ConversionCacheService`: `cachePathFor(bookId: number, source: { fileId: number; fileHash: string | null; mtimeMs: number }, targetFormat: string): string`; `find(path: string): Promise<{ path: string; sizeBytes: number } | null>`; `finalize(tmpPath: string, targetPath: string): Promise<{ path: string; sizeBytes: number }>`; `pruneExpired(cutoff: Date): Promise<number>`; `pruneToMaxBytes(maxBytes: number): Promise<number>`.

- [ ] **Step 1: Write the failing client tests**

`conversion-worker.client.test.ts` with a stubbed global `fetch`: unconfigured client returns `isConfigured() === false` and `convert` throws `ConversionWorkerUnavailableError` without calling fetch; a network rejection maps to the same error; a 422 response maps to `ConversionFailedError` carrying the sanitized worker message; a 403 maps to `ConversionPathNotAllowedError`; a successful call sends the bearer token header and returns the parsed body; a hanging fetch aborts after `requestTimeoutMs` (use fake timers or a 50 ms configured timeout) and throws the unavailable error.

- [ ] **Step 2: Run it to see it fail**

Run: `cd server && npx vitest run src/modules/conversion/conversion-worker.client.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the client**

Inject `conversionConfig` via `@Inject(conversionConfig.KEY)`. Use `AbortSignal.timeout(this.config.requestTimeoutMs)`, `${workerUrl}/convert`, `content-type: application/json`. Map `AbortError` and network errors to `ConversionWorkerUnavailableError`. Never log the token.

- [ ] **Step 4: Verify the client tests pass**

Run: `cd server && npx vitest run src/modules/conversion/conversion-worker.client.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing cache tests**

With a temp `outputRoot`: `cachePathFor(7, { fileId: 3, fileHash: 'abc', mtimeMs: 1 }, 'pdf')` ends with `7/3-abc-pdf.pdf`; `find` returns null when the file is missing or zero bytes and the size when present; `finalize` writes atomically (target only appears after the call, tmp removed); `pruneExpired` deletes files older than the cutoff and keeps newer ones; `pruneToMaxBytes(10)` deletes oldest-by-mtime files until the total is under the cap.

- [ ] **Step 6: Run them to see them fail, implement, verify**

Extension map: `epub`/`kepub` -> `.epub`, `pdf` -> `.pdf`, `mobi` -> `.mobi`, `azw3` -> `.azw3`, `fb2` -> `.fb2`. `finalize` uses `rename` (same filesystem). `pruneToMaxBytes` walks recursively, sums sizes, sorts by mtime ascending. Run the suite -> PASS.

- [ ] **Step 7: Commit**

```bash
git add server/src/modules/conversion
git commit -m "feat(conversion): add worker client and conversion cache"
```

---

### Task 5: Conversion runner and Jobs-area adapter

**Files:**

- Create: `server/src/modules/conversion/conversion-runner.service.ts`
- Create: `server/src/modules/conversion/conversion-job-source.ts`
- Test: `conversion-runner.service.test.ts`, `conversion-job-source.test.ts`

**Interfaces:**

- Consumes: `ConversionJobsRepository`, `ConversionWorkerClient`, `ConversionCacheService`, `JobSourceRegistry`, `JobChangesService`, `LibraryService`.
- Produces:
  - `ConversionRunnerService { enqueue(jobId: number): void }` implementing `OnApplicationBootstrap`, `OnModuleDestroy`.
  - `ConversionJobSource` implementing `JobSource<ConversionJobRow & { bookTitle: string }>` with `type = 'format-conversion' as const`, `failedWindowMs = 7 * 24 * 60 * 60 * 1000` and `access(user) = { own: true, all: user.isSuperuser }`.

- [ ] **Step 1: Write the failing runner tests**

Mock the repository, client, cache and notifier. Cases: on bootstrap, `resetRunning` is called and queued rows are processed; a job whose cache already exists is marked completed without calling the worker; a successful worker call marks completed with its output and notifies the Jobs area; a worker error marks failed with a sanitized message and notifies; `concurrency: 1` never runs two jobs at once (resolve the first conversion only after asserting the second was not started); two enqueued jobs for the same book both end completed on the same valid cache path.

- [ ] **Step 2: Run them to see them fail**

Run: `cd server && npx vitest run src/modules/conversion/conversion-runner.service.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the runner**

Follow the in-memory queue pattern in `BookDuplicatesService` (private queue, `shift()` loop, `OnApplicationBootstrap`). `process(job)`: load the source file through the book module's access-checked method (Task 6 adds `BookService.getConversionSource`; until then use a narrow injected interface `ConversionBookSource` defined in this task and implemented in Task 6); compute the cache path, `find` it, else call `worker.convert` writing to `cachePath + '.tmp-' + jobId` then `cache.finalize`. Catch everything, `markFailed` with `sanitizeLogValue`-safe text, and log `[conversion.run] [start|end|fail] jobId= bookId= durationMs= errorClass=`.

- [ ] **Step 4: Verify the runner tests pass**

Run: `cd server && npx vitest run src/modules/conversion/conversion-runner.service.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing job-source tests**

Mirror `duplicate-scan-job-source.test.ts`: `access` is own-only for a normal user and all for a superuser; `list` maps DB status strings and clamps `limit`; `counts` maps queue/failed; `describe` returns `{ title }` subjects and hides books from libraries the viewer cannot access; `actions` is empty and `act` returns `[]`.

- [ ] **Step 6: Run them to see them fail, implement, verify**

Register in `onModuleInit` via `registry.register(this)` exactly like `DuplicateScanJobSource`. Run -> PASS.

- [ ] **Step 7: Commit**

```bash
git add server/src/modules/conversion
git commit -m "feat(conversion): add conversion runner and jobs adapter"
```

---

### Task 6: API endpoints and book module access

**Files:**

- Create: `server/src/modules/conversion/conversion.controller.ts`, `conversion.service.ts`, `conversion.module.ts`, `dto/convert-book.dto.ts`
- Modify: `server/src/modules/book/book.service.ts` (add two access-checked methods)
- Modify: `server/src/app.module.ts` (import `ConversionModule`)
- Test: `conversion.controller.test.ts`, `conversion.service.test.ts`

**Interfaces:**

- Consumes: Tasks 2, 4, 5; `BookService`, `sendFileResponse` from `common/utils/file-range-response.utils`, `resolveBookMimeType` from the book module, `Permission.LibraryDownload`.
- Produces:
  - `BookService.assertBookAccess(bookId: number, user: RequestUser): Promise<{ id: number; title: string }>`
  - `BookService.listConversionFiles(bookId: number, user: RequestUser): Promise<Array<{ id: number; format: string | null; absolutePath: string; sizeBytes: number | null; fileHash: string | null; mtimeMs: number; role: string }>>`
  - Routes (controller `@Controller('books')`, all with `@RequirePermission(Permission.LibraryDownload)`):
    - `GET :bookId/formats` -> `BookFormatsResponse`
    - `POST :bookId/convert` (body `ConvertBookDto { targetFormat: ConversionTargetFormat }`) -> `{ jobId: number }`
    - `GET :bookId/conversions/:jobId` -> `ConversionJobStatusResponse`
    - `GET :bookId/download/:format` -> file stream, or `202 { jobId: number }`

- [ ] **Step 1: Add the access-checked book methods (with tests)**

In `book.service.test.ts`, add: a non-owner gets `ForbiddenException`; a missing book gets `NotFoundException`; an owner gets the title; `listConversionFiles` excludes audio files and rows with `role !== 'content'`. Reuse the same library scoping `verifyFileAccess` uses, so `ConversionModule` never touches book tables.

- [ ] **Step 2: Write the failing service tests**

`conversion.service.test.ts` with mocked dependencies: `formats` marks a stored EPUB as `stored: true` and lists PDF as `convertible: true`; when `CONVERTER_URL` is unset, no option has `convertible: true`; `convert` rejects a format that is already stored with `BadRequestException`; an unsupported source/target pair returns `BadRequestException`; a source over `maxSourceBytes` throws `ConversionSourceTooLargeError`; a cache hit creates a completed job and does not enqueue; a miss creates a queued job and enqueues it; `download` streams a stored file, streams a completed cached conversion, returns `202` with the running job id, and queues one when none exists; `download` for a user without access throws `ForbiddenException` even when a completed job exists (Review Focus 4); `download` with an unknown format throws `NotFoundException`.

- [ ] **Step 3: Run them to see them fail**

Run: `cd server && npx vitest run src/modules/conversion/conversion.service.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 4: Implement the service**

`formats(bookId, user)`: assert access, list files, build one option per format in `CONVERSION_TARGET_FORMATS` order (stored formats first), `convertible` only when the worker is configured and a source file exists whose matrix includes the target, `lossy` when the best source is `pdf` and the target is reflowable. `convert(...)`: assert access, reject stored formats, pick the source (prefer `epub`, then `mobi`/`azw3`/`fb2`, then `pdf`; primary role first), size cap, cache hit -> completed row, else queued row + `runner.enqueue(row.id)`. `download(...)`: assert access first, stored file -> `sendFileResponse` with `Content-Disposition: attachment` and `resolveBookMimeType`, completed job with an existing file -> same, queued/running -> `202`, none -> create + enqueue and `202`. Map domain errors to HTTP: worker unavailable -> `ServiceUnavailableException` (503), unsupported pair or already stored -> `BadRequestException`, source too large -> `PayloadTooLargeException`, path not allowed -> `BadRequestException`.

- [ ] **Step 5: Verify the service tests pass**

Run: `cd server && npx vitest run src/modules/conversion/conversion.service.test.ts`
Expected: PASS.

- [ ] **Step 6: Write the controller**

Thin HTTP layer only: `ParseIntPipe` params, `@CurrentUser()`, `@Body()` DTO with `@IsIn(CONVERSION_TARGET_FORMATS)`, `@RouteConfig({ compress: false })` on the download route, and `reply` headers set in the service's stream path. Mirror `book-duplicates.controller.ts`.

- [ ] **Step 7: Write the controller test, wire the module, run everything**

`conversion.controller.test.ts`: each route rejects without auth/permission metadata and returns the service result with `Test.createTestingModule`. Add `ConversionModule` to `app.module.ts` with `JobSourceRegistry`/jobs exports available (check how `book-duplicates` imports `JobsModule`). Run `cd server && npx vitest run src/modules/conversion src/modules/book/book.service.test.ts` -> PASS.

- [ ] **Step 8: Commit**

```bash
git add server/src/modules/conversion server/src/modules/book server/src/app.module.ts
git commit -m "feat(conversion): add conversion API and download endpoints"
```

---

### Task 7: Retention cleanup

**Files:**

- Create: `server/src/modules/conversion/conversion-cleanup.service.ts`
- Test: `conversion-cleanup.service.test.ts`
- Modify: `conversion.module.ts` (provide the service)

**Interfaces:**

- Consumes: `ConversionCacheService.pruneExpired/pruneToMaxBytes`, `ConversionJobsRepository.deleteFinishedBefore`, `conversionConfig`.
- Produces: `ConversionCleanupService` implementing `OnApplicationBootstrap`.

- [ ] **Step 1: Write the failing test**

With temp dirs and mocks: files and finished job rows older than `cacheTtlDays` are deleted, running/queued rows are not; after TTL pruning the cache is trimmed to `cacheMaxBytes`; failures are logged and swallowed so app startup is not blocked.

- [ ] **Step 2: Run it to see it fail, implement, verify**

Run: `cd server && npx vitest run src/modules/conversion/conversion-cleanup.service.test.ts` -> FAIL. Implement bootstrap cleanup with `[conversion.cleanup] [start|end|fail]` logs (`removedFiles`, `removedJobs`, `durationMs`). Re-run -> PASS.

- [ ] **Step 3: Commit**

```bash
git add server/src/modules/conversion
git commit -m "feat(conversion): prune expired conversion cache"
```

---

### Task 8: Client download UI

**Files:**

- Create: `client/src/features/book/composables/useBookFormats.ts`
- Modify: `client/src/features/book/composables/useBookDownload.ts`
- Modify: `client/src/features/book/components/BookDownloadButton.vue`
- Modify: `client/src/locales/en.json`
- Test: `client/src/features/book/composables/__tests__/useBookFormats.spec.ts`, `useBookDownload.spec.ts`

**Interfaces:**

- Consumes: `apiJson` from `@/lib/api-json`, `downloadFromUrl` from `@/lib/download`, `BookFormatsResponse`, `ConversionJobStatusResponse`.
- Produces:
  - `useBookFormats(bookId: MaybeRef<number>)` -> `{ options: Ref<BookFormatOption[]>; isLoading: Ref<boolean>; error: Ref<string | null>; load(): Promise<void> }`.
  - `useBookDownload` additionally returns `convertAndDownload(bookId: number, targetFormat: string): Promise<void>`.

- [ ] **Step 1: Write the failing composable tests**

`useBookFormats.spec.ts`: `load` calls `GET /api/v1/books/5/formats` and fills `options`; an API failure sets `error` and leaves `options` empty.
`useBookDownload.spec.ts`: `convertAndDownload(5, 'pdf')` posts to `/api/v1/books/5/convert`, then polls `/api/v1/books/5/conversions/9` every 2 s (fake timers) until `completed`, then calls `downloadFromUrl('/api/v1/books/5/download/pdf', ...)`; a `failed` status shows an error toast and stops polling; polling stops after the timeout.

- [ ] **Step 2: Run them to see them fail**

Run: `cd client && npx vitest run src/features/book/composables/__tests__/useBookDownload.spec.ts`
Expected: FAIL, `convertAndDownload` is not a function.

- [ ] **Step 3: Implement both composables**

Poll with `setTimeout` chained recursively, clear on completion/failure/unmount (`onScopeDispose`), and reuse the existing toast/progress helpers. Keep the i18n `t` access through the global instance as the file already does.

- [ ] **Step 4: Update the button and copy**

In `BookDownloadButton.vue`, below the stored-file rows render a "Convert to" section for `options` where `convertible && !stored`; each row is a `Button` with `@click="handleConvertDownload(option)"` (bare reference), disabled while `isDownloading`, showing a spinner row while converting. Add the English keys `book.download.convertSection`, `convertAction` ("Convert to {format}"), `converting` ("Converting to {format}..."), `convertFailed`, `formatsFailed`, `lossyHint` ("Layout may be lost when converting from PDF"). Call `load()` on mount.

- [ ] **Step 5: Verify**

Run: `cd client && npx vitest run src/features/book/composables/__tests__ && npx vue-tsc --noEmit -p tsconfig.app.json` (or the project's type-check script).
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add client/src/features/book client/src/locales/en.json
git commit -m "feat(conversion): add convert-on-demand to book download menu"
```

---

### Task 9: Compose profile, env template, start script and docs

**Files:**

- Modify: `docker-compose.yml` (new `converter` service under profile `converter`)
- Modify: `.env.example` (commented `CONVERTER_*` block)
- Modify: `start-docker.sh` (generate `CONVERTER_TOKEN`, new `--converter` flag)
- Create: `docs/CONVERSION.md`

**Interfaces:**

- Consumes: the worker image built in Task 3, `CONVERTER_URL`/`CONVERTER_TOKEN` read by Task 1's config.
- Produces: a documented, opt-in one-command path: `./start-docker.sh --converter`.

- [ ] **Step 1: Add the compose service**

```yaml
converter:
  container_name: bookorbit-converter
  image: bookorbit-converter:local
  build:
    context: .
    dockerfile: workers/converter/Dockerfile
  profiles: ["converter"]
  restart: unless-stopped
  init: true
  environment:
    CONVERTER_TOKEN: ${CONVERTER_TOKEN:-}
    CONVERTER_BOOKS_ROOT: /books
    CONVERTER_OUTPUT_ROOT: /data/conversions
    PORT: 8788
  volumes:
    - ${BOOKS_HOST_PATH:-./books}:/books:ro
    - ./data/app:/data
  read_only: true
  tmpfs: ["/tmp"]
  cap_drop: [ALL]
  security_opt: ["no-new-privileges:true"]
  expose: ["8788"]
  stop_grace_period: 30s
```

Add to the `app` environment: `CONVERTER_URL: ${CONVERTER_URL:-}` and `CONVERTER_TOKEN: ${CONVERTER_TOKEN:-}`.

- [ ] **Step 2: Extend the env generation in `start-docker.sh`**

In the block that fills placeholders, also fill `CONVERTER_TOKEN` with `openssl rand -hex 32` when empty, and always ensure `CONVERTER_URL=` exists (empty by default). With `--converter`, set `CONVERTER_URL=http://converter:8788` and append `converter` to `COMPOSE_PROFILES` (comma-separated, deduplicated). Print either "Converter enabled at ..." or "Converter disabled: pass --converter to enable it".

- [ ] **Step 3: Update `.env.example`**

Commented block documenting `CONVERTER_URL`, `CONVERTER_TOKEN`, `CONVERTER_ENABLED_FORMATS`, `CONVERTER_MAX_SOURCE_BYTES`, `CONVERTER_CACHE_TTL_DAYS`, `CONVERTER_CACHE_MAX_BYTES`, `CONVERTER_CONCURRENCY`, and the note that the worker runs under the `converter` compose profile.

- [ ] **Step 4: Write `docs/CONVERSION.md`**

What it does, the format matrix, enabling (`./start-docker.sh --converter` or `docker compose --profile converter up -d`), env vars, cache location and pruning, worker health check (`curl -H "Authorization: Bearer $CONVERTER_TOKEN" ...` is not needed for `/health`), and troubleshooting: worker unavailable, path outside `/books`, lossy PDF conversions.

- [ ] **Step 5: Verify end to end**

Run: `bash -n start-docker.sh && ./start-docker.sh --converter`
Expected: the stack comes up, `docker compose ps` shows `bookorbit-converter`, and `curl -s localhost:3001/api/v1/books/1/formats` returns `401` (route exists, auth enforced). Then log in as admin, open a book, convert an EPUB to PDF, and confirm the PDF downloads and a second request is instant (cache hit).

- [ ] **Step 6: Commit**

```bash
git add docker-compose.yml .env.example start-docker.sh docs/CONVERSION.md
git commit -m "feat(conversion): add converter compose profile and setup docs"
```
