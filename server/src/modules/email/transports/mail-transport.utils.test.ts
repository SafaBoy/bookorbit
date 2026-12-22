import { Readable } from 'node:stream';

import { httpTransportError, postJson, probeFetch, providerMessage, readAttachmentStream } from './mail-transport.utils';

describe('readAttachmentStream', () => {
  it('rejects an attachment over the cap, destroys the stream and never sends', async () => {
    const stream = Readable.from(Buffer.alloc(11));

    await expect(readAttachmentStream(stream, 10)).rejects.toMatchObject({
      options: { retryable: false },
    });
    expect(stream.destroyed).toBe(true);
  });

  it('returns the whole stream as a buffer under the cap', async () => {
    await expect(readAttachmentStream(Readable.from(Buffer.from('book')), 10)).resolves.toEqual(Buffer.from('book'));
  });
});

describe('postJson', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('marks an aborted request indeterminate and a network error retryable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    await expect(postJson({ url: 'https://x.dev', headers: {}, body: {} })).rejects.toMatchObject({
      options: { indeterminate: true, retryable: false },
    });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(postJson({ url: 'https://x.dev', headers: {}, body: {} })).rejects.toMatchObject({
      options: { retryable: true },
    });
  });

  it('posts json and returns the status, parsed body and text', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 202,
      text: () => Promise.resolve('{"id":"m-1"}'),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await postJson({ url: 'https://x.dev/send', headers: { authorization: 'Bearer k' }, body: { a: 1 } });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://x.dev/send',
      expect.objectContaining({
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer k' },
        body: '{"a":1}',
      }),
    );
    expect(result).toEqual({ status: 202, body: { id: 'm-1' }, text: '{"id":"m-1"}', headers: {} });
  });

  it('keeps a non-json body as text with a null parsed body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 502, text: () => Promise.resolve('<html>bad gateway</html>') }));

    await expect(postJson({ url: 'https://x.dev', headers: {}, body: {} })).resolves.toEqual({
      status: 502,
      body: null,
      text: '<html>bad gateway</html>',
      headers: {},
    });
  });
});

describe('probeFetch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps a probe timeout to indeterminate and a network failure to retryable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    await expect(probeFetch('https://x.dev', {})).rejects.toMatchObject({
      options: { indeterminate: true, retryable: false },
    });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(probeFetch('https://x.dev', {})).rejects.toMatchObject({
      options: { retryable: true },
    });
  });

  it('returns the response when the probe reaches the provider', async () => {
    const response = { ok: true, status: 200 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    await expect(probeFetch('https://x.dev', { headers: { authorization: 'Bearer k' } })).resolves.toBe(response);
  });
});

describe('providerMessage', () => {
  it('collapses whitespace and slices to 300 chars', () => {
    expect(providerMessage('  bad\n\tthing  ', 'fallback')).toBe('bad thing');
    expect(providerMessage({ errors: [{ message: 'nope' }] }, 'fallback')).toBe('nope');
    expect(providerMessage('x'.repeat(400), 'fallback')).toHaveLength(300);
    expect(providerMessage(undefined, 'fallback')).toBe('fallback');
  });
});

describe('httpTransportError', () => {
  it('is final for 4xx except 408 and 429, retryable for 408, 429 and 5xx', () => {
    expect(httpTransportError(401, 'bad key').options).toMatchObject({ retryable: false, statusCode: 401 });
    expect(httpTransportError(400, 'bad').options.retryable).toBe(false);
    expect(httpTransportError(422, 'bad').options.retryable).toBe(false);
    expect(httpTransportError(408, 'slow').options.retryable).toBe(true);
    expect(httpTransportError(429, 'rate').options.retryable).toBe(true);
    expect(httpTransportError(503, 'down').options.retryable).toBe(true);
  });
});
