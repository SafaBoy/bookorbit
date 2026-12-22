import { Readable } from 'node:stream';

import type { OutboundMailMessage, TransportConfig } from './mail-transport';
import { createMailersendTransport } from './mailersend.mail-transport';

const config: TransportConfig = {
  kind: 'mailersend',
  fromName: 'Reader',
  fromAddress: 'r@x.dev',
  host: '',
  port: 587,
  username: null,
  password: 'mlsn-key',
  auth: true,
  ssl: false,
  startTls: true,
  tlsRejectUnauthorized: true,
  apiDomain: null,
  apiRegion: null,
};

const message: OutboundMailMessage = {
  from: { name: 'Reader', address: 'r@x.dev' },
  to: 'to@x.dev',
  subject: 'Hello',
  text: 'Body',
  html: '<p>Body</p>',
  attachments: [{ filename: 'book.epub', contentType: 'application/epub+zip', open: () => Promise.resolve(Readable.from('book')) }],
};

function stubFetch(response: { status: number; text: string; headers?: Record<string, string> }) {
  const fetchMock = vi.fn().mockResolvedValue({
    status: response.status,
    text: () => Promise.resolve(response.text),
    headers: new Headers(response.headers),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('createMailersendTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the payload with a bearer token and reads the message id header', async () => {
    const fetchMock = stubFetch({
      status: 202,
      text: '',
      headers: { 'x-message-id': 'ms-1' },
    });

    const result = await createMailersendTransport(config).send(message);

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.mailersend.com/v1/email');
    const init = fetchMock.mock.calls[0][1];
    expect(init.headers.authorization).toBe('Bearer mlsn-key');
    const body = JSON.parse(init.body);
    expect(body.from).toEqual({ email: 'r@x.dev', name: 'Reader' });
    expect(body.to).toEqual([{ email: 'to@x.dev' }]);
    expect(body.subject).toBe('Hello');
    expect(body.text).toBe('Body');
    expect(body.html).toBe('<p>Body</p>');
    expect(body.attachments[0]).toEqual({
      filename: 'book.epub',
      content: Buffer.from('book').toString('base64'),
    });
    expect(result.messageId).toBe('ms-1');
  });

  it('is final with the provider message on 422', async () => {
    stubFetch({ status: 422, text: JSON.stringify({ message: 'invalid recipient' }) });

    await expect(createMailersendTransport(config).send(message)).rejects.toMatchObject({
      message: 'invalid recipient',
      options: { retryable: false, statusCode: 422 },
    });
  });

  it('is retryable on 503', async () => {
    stubFetch({ status: 503, text: JSON.stringify({ message: 'unavailable' }) });

    await expect(createMailersendTransport(config).send(message)).rejects.toMatchObject({
      options: { retryable: true, statusCode: 503 },
    });
  });
});
