import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ConversionFailedError,
  ConversionFormatNotSupportedError,
  ConversionPathNotAllowedError,
  ConversionSourceTooLargeError,
  ConversionWorkerUnavailableError,
} from './conversion.errors';
import { ConversionWorkerClient } from './conversion-worker.client';

const baseConfig = { workerUrl: 'http://converter:8788', workerToken: 'worker-secret', requestTimeoutMs: 5000 };

function makeClient(overrides: Partial<typeof baseConfig> = {}) {
  return new ConversionWorkerClient({ ...baseConfig, ...overrides } as never);
}

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response;
}

const input = {
  jobId: 1,
  sourcePath: '/books/a.epub',
  sourceFormat: 'epub',
  targetFormat: 'pdf',
  outputPath: '/data/conversions/1.pdf',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ConversionWorkerClient', () => {
  it('is unconfigured without a url or token and refuses to convert without calling fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const client = makeClient({ workerUrl: undefined, workerToken: undefined });

    expect(client.isConfigured()).toBe(false);
    await expect(client.convert(input)).rejects.toBeInstanceOf(ConversionWorkerUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps network failures to a worker unavailable error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await expect(makeClient().convert(input)).rejects.toBeInstanceOf(ConversionWorkerUnavailableError);
  });

  it('sends the bearer token and returns the parsed conversion result', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { outputPath: input.outputPath, sizeBytes: 42 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await makeClient().convert(input);

    expect(result).toEqual({ outputPath: input.outputPath, sizeBytes: 42 });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://converter:8788/convert',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        headers: expect.objectContaining({
          Authorization: 'Bearer worker-secret',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify(input),
      }),
    );
  });

  it('maps 422 to a failed conversion carrying the worker message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(422, { error: 'ebook-convert exited with code 1' })));

    const error = await makeClient()
      .convert(input)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConversionFailedError);
    expect((error as Error).message).toBe('ebook-convert exited with code 1');
  });

  it('maps 403 to a path not allowed error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(403, { error: 'Path outside allowed root' })));

    await expect(makeClient().convert(input)).rejects.toBeInstanceOf(ConversionPathNotAllowedError);
  });

  it('maps 413 to a source too large error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(413, { error: 'Source too large' })));

    await expect(makeClient().convert(input)).rejects.toBeInstanceOf(ConversionSourceTooLargeError);
  });

  it('maps 400 to a format not supported error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(400, { error: 'Unsupported conversion' })));

    await expect(makeClient().convert(input)).rejects.toBeInstanceOf(ConversionFormatNotSupportedError);
  });

  it('aborts a hanging request after the configured timeout', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted', 'AbortError')));
          }),
      ),
    );

    await expect(makeClient({ requestTimeoutMs: 25 }).convert(input)).rejects.toBeInstanceOf(ConversionWorkerUnavailableError);
  });

  it('returns worker health', async () => {
    const health = { ok: true, tools: { ebookConvert: true, kepubify: false } };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, health));
    vi.stubGlobal('fetch', fetchMock);

    await expect(makeClient().health()).resolves.toEqual(health);
    expect(fetchMock).toHaveBeenCalledWith('http://converter:8788/health', expect.objectContaining({ method: 'GET' }));
  });
});
