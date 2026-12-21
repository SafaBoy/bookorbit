# Format conversion

BookOrbit can convert a book to another format on demand, straight from the book's download
menu. Conversions run in a separate, opt-in converter worker so the app image stays small and
Calibre never runs inside the main container.

## What it does

- The download menu lists every format the book has (`stored`) plus every format it can be
  converted to (`convertible`).
- Choosing a conversion queues a job. The Jobs area shows its progress and history.
- The converted file is cached on disk. Asking for the same book and format again downloads the
  cached file instantly instead of converting twice.
- Conversions are lazy: nothing is converted until someone asks for it.

## Format matrix

Sources are picked automatically, preferring the best quality file (EPUB first, then
MOBI/AZW3/FB2, then PDF).

| Source format | Can convert to              |
| ------------- | --------------------------- |
| EPUB          | PDF, MOBI, AZW3, FB2, KEPUB |
| PDF           | EPUB                        |
| MOBI          | EPUB                        |
| AZW3          | EPUB                        |
| FB2           | EPUB                        |

Converting a PDF is lossy: fixed layout and complex tables do not survive a reflow. The UI warns
before starting such a conversion.

## Enabling the worker

The worker is opt-in and runs under the `converter` compose profile.

With the helper script:

```bash
./start-docker.sh --converter
```

Or manually:

```bash
docker compose --profile converter up -d
```

The worker is private to the compose network. It is not exposed on the host; only BookOrbit
talks to it at `http://converter:8788`.

## Environment variables

All of these are optional; the defaults are shown in `.env.example`.

| Variable                     | Default                    | Purpose                                                                                |
| ---------------------------- | -------------------------- | -------------------------------------------------------------------------------------- |
| `CONVERTER_URL`              | (empty)                    | Worker address, `http://converter:8788` in Docker. Conversion is disabled while empty. |
| `CONVERTER_TOKEN`            | (generated)                | Shared bearer token between BookOrbit and the worker.                                  |
| `CONVERTER_ENABLED_FORMATS`  | `epub,pdf,mobi,azw3,kepub` | Target formats offered in the UI.                                                      |
| `CONVERTER_MAX_SOURCE_BYTES` | `268435456` (256 MB)       | Refuse larger source files.                                                            |
| `CONVERTER_CACHE_TTL_DAYS`   | `30`                       | Delete cached conversions older than this.                                             |
| `CONVERTER_CACHE_MAX_BYTES`  | `21474836480` (20 GB)      | Cap the cache size; oldest files are removed first.                                    |
| `CONVERTER_CONCURRENCY`      | `1`                        | How many conversions may run at once.                                                  |

`./start-docker.sh` generates `CONVERTER_TOKEN` when it is empty.

## Cache

Conversions are written to `data/app/conversions/<bookId>/` on the host (the worker writes to
`/data/conversions`). The cache is pruned on every app start: files older than the TTL are
deleted, then the oldest remaining files are removed until the cache fits the size cap. Finished
job rows are pruned at the same time.

## Health check

`GET /health` needs no token:

```bash
docker compose exec converter node -e \
  "fetch('http://127.0.0.1:8788/health').then(r=>r.json()).then(console.log)"
```

It reports whether `ebook-convert` (Calibre) and `kepubify` were found on the worker's PATH.

## Troubleshooting

- **"Conversion failed" with the worker unavailable**: the `converter` profile is not running, or
  `CONVERTER_URL` is empty. Start it with `./start-docker.sh --converter` and check
  `docker compose ps`.
- **Path not allowed**: the book file lives outside the folders mounted into the worker. The
  worker only reads `${BOOKS_HOST_PATH}` (mounted at `/books`). Add the extra library folder as a
  read-only mount to the `converter` service.
- **PDF to EPUB looks wrong**: PDF conversion is lossy. Keep the PDF as well and only convert for
  devices that cannot read it.
- **Source too large**: raise `CONVERTER_MAX_SOURCE_BYTES` if you really need to convert a very
  large file.
- **Format missing from the menu**: it is not in `CONVERTER_ENABLED_FORMATS`, or no source format
  can produce it (see the matrix).
