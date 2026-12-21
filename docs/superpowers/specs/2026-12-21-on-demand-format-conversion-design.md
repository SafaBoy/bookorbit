# On-Demand Format Conversion

Design doc for BookOrbit. Status: proposed (awaiting approval).

## Intent

A book should be downloadable in any practical format without the user managing files by hand. If the
library holds an EPUB, a user who needs a PDF (or MOBI, AZW3, KEPUB) should still get one, transparently
and with no way to end up with a broken or partial file. Conversions happen on demand, never up front,
so the library does not multiply in size.

## Goals

- Download any book in any enabled target format from the web UI.
- Reuse an existing file when the book already has that format.
- Convert in the background with visible progress and clear failures.
- Cache converted output so the same conversion runs once.
- Never delete or overwrite an original file.

## Non-goals

- Converting every book into every format up front.
- Merging duplicate book entries that hold different formats (follow-up feature).
- Perfect PDF fidelity. PDF to reflowable formats is inherently lossy and the UI must say so.
- Conversion for formats the app cannot read.

## Constraints found in the codebase

- `book_files` already models several files per book, with `books.primaryFileId`: attaching a converted
  file is a solved shape, not a new one.
- There is no general conversion engine. The only converter is Kobo's EPUB to KEPUB (kepubify) in
  `server/src/modules/kobo/services/kepub-conversion.service.ts`.
- The app image is Alpine (`node:26-alpine`), and Calibre is not packaged for Alpine. Putting
  `ebook-convert` in the app image would mean changing base images and adding roughly a gigabyte.
- There is a `jobs` module with websocket progress (`jobs.gateway.ts`), and worker containers are an
  established pattern (`read-aloud-worker`, `kokoro` in `docker-compose.yml`, opt-in profiles).
- The app runs with a read-only root filesystem; only `/data` and `/books` are writable mounts.
- Downloads go through `GET /books/files/:fileId/download` with library access checks.

## Approaches

### A. Convert up front and store every format

Rejected. The user chose on-demand. It also multiplies storage and bakes lossy conversions into the
library permanently.

### B. Add Calibre to the app image

Rejected. Alpine has no Calibre package, the image would have to move to Debian, and the hardened slim
image grows by about a gigabyte for a feature most users will not use.

### C. Converter worker plus a server conversion module (chosen)

The app stays slim. A separate opt-in worker container (Debian slim, with Calibre and kepubify) exposes
a small token-authenticated HTTP API. The server owns the job, caching, permissions and UI wiring. This
matches the read-aloud worker pattern already in the compose file, and the converter can be swapped or
scaled independently.

## Design

### Converter worker (`workers/converter/`)

- Debian slim image with `calibre` (for `ebook-convert`) and `kepubify`.
- Tiny Node HTTP server using only built-in modules (same spirit as the read-aloud worker).
- Shared mounts: the books volume read-only, the app data volume read-write.
- Endpoints:
  - `GET /health` returns tool availability (`ebook-convert`, `kepubify`).
  - `POST /convert` with `{ jobId, sourcePath, sourceFormat, targetFormat, outputPath }`.
    `sourcePath` and `outputPath` must resolve inside the allowed roots (`/books` read-only,
    `/data/conversions` write-only). The worker validates this itself and runs the converter with
    `spawn` and an argument array, never a shell string.
- Bearer token auth via `CONVERTER_TOKEN` (same shape as `READ_ALOUD_WORKER_TOKEN`).
- Target matrix: EPUB to PDF, MOBI, AZW3, KEPUB; PDF to EPUB; MOBI/AZW3 to EPUB; FB2 to EPUB.
  Anything else is rejected with a clear error rather than a bad file.

### Server module (`server/src/modules/conversion/`)

- Controller, service, worker client, cache service, DTOs, tests, following the usual module shape.
- API:
  - `GET /books/:bookId/formats` returns stored formats plus convertible targets, with a
    `lossy` flag for PDF sources.
  - `POST /books/:bookId/convert` body `{ targetFormat }` creates a jobs entry and returns `jobId`.
  - `GET /books/:bookId/download/:format` serves the file when stored or cached, `409` with the
    `jobId` while a conversion is running, and `202 { jobId }` when it just queued one.
- Cache: `data/app/conversions/<bookId>/<sourceHash>-<targetFormat>.<ext>`. A hit is served
  immediately, so each conversion runs once per source file. A TTL cleanup reuses the existing
  cleanup service.
- The worker is called with paths relative to the shared volumes after the server resolves and
  validates the book file's real path.
- Permissions: every endpoint goes through the same library access checks as file download, and
  jobs are user-scoped.
- Config (`appConfig`): `CONVERTER_URL`, `CONVERTER_TOKEN`, `CONVERTER_ENABLED_FORMATS`
  (default `epub,pdf,mobi,azw3,kepub`), `CONVERTER_MAX_SOURCE_BYTES`, `CONVERTER_CACHE_TTL_DAYS`.
  When `CONVERTER_URL` is unset the feature is hidden, not broken.

### UI

- Book detail gets a "Download as" menu listing stored formats (instant) and convertible ones
  (labelled "convert on demand", with a lossy hint for PDF to EPUB).
- Choosing a convertible format starts the job and shows progress from the jobs gateway, then
  triggers the download automatically.
- Failures surface as a toast with the worker's sanitized message; the menu stays usable.

### Failure handling and security

- Never delete or overwrite originals. Output is written to a temp file, validated (non-empty, EPUB
  is a valid zip, PDF header), then moved into the cache atomically.
- Worker down or unset: the menu hides conversion options; direct API calls return
  `503 Converter unavailable`.
- Path traversal is blocked on both sides (server resolves real paths; worker re-validates).
- Token comparison is constant-time, and the token is never logged.
- Structured logs follow the `[conversion.run] [start|end|fail]` format with `jobId`, `bookId`,
  `durationMs` and sanitized errors.

### Tests

- Server unit tests: permission checks, cache hit/miss, format matrix, path validation, error mapping.
- Worker tests: path allowlist, argument construction, output validation, with a small real EPUB.
- E2E: convert EPUB to PDF with the worker profile up (optional, tagged like existing e2e suites).

### Rollout

- New compose profile `converter` (opt-in, like `tts`), documented in `docs/`.
- `start-docker.sh` keeps working unchanged; the worker is off unless the profile is enabled.

## Decisions left to the builder

- Exact UI placement of the menu and copy.
- Whether the converted file is also attached to `book_files` or stays cache-only (recommend
  cache-only; attaching would make conversions look like library content).
- Cache size cap versus TTL-only cleanup.
