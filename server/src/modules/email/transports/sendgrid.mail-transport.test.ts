import { Readable } from 'node:stream';

import { createSendgridTransport } from './sendgrid.mail-transport';
import type { OutboundMailMessage, TransportConfig } from './mail-transport';

const config: TransportConfig = {
  kind: 'sendgrid',
  fromName: 'Reader',
  fromAddress: 'r@x.dev',
  host: '',
  port: 587,
  username: null,
  password: 'SG.key',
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

function stubFetch(response: { status: number; text: string; headers?: Headers }) {
  const fetchMock = vi.fn().mockResolvedValue({
    status: response.status,
    text: () => Promise.resolve(response.text),
    headers: response.headers ?? new Headers(),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('createSendgridTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the v3 payload with bearer auth and returns the message id header', async () => {
    const fetchMock = stubFetch({ status: 202, text: '', headers: new Headers({ 'X-Message-Id': 'sg-1' }) });

    const result = await createSendgridTransport(config).send(message);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.sendgrid.com/v3/mail/send',
      expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ authorization: 'Bearer SG.key' }) }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.personalizations[0].to[0].email).toBe('to@x.dev');
    expect(body.from.email).toBe('r@x.dev');
    expect(body.content).toEqual([
      { type: 'text/plain', value: 'Body' },
      { type: 'text/html', value: '<p>Body</p>' },
    ]);
    expect(body.attachments[0]).toMatchObject({
      filename: 'book.epub',
      type: 'application/epub+zip',
      content: Buffer.from('book').toString('base64'),
    });
    expect(result).toEqual({ messageId: 'sg-1', providerResponse: null });
  });

  it('is final with the provider message on 401', async () => {
    stubFetch({ status: 401, text: JSON.stringify({ errors: [{ message: 'invalid key' }] }) });

    await expect(createSendgridTransport(config).send(message)).rejects.toMatchObject({
      message: 'invalid key',
      options: { retryable: false, statusCode: 401 },
    });
  });

  it('is retryable on 429', async () => {
    stubFetch({ status: 429, text: JSON.stringify({ errors: [{ message: 'rate limited' }] }) });

    await expect(createSendgridTransport(config).send(message)).rejects.toMatchObject({
      options: { retryable: true, statusCode: 429 },
    });
  });

  it('turns a non-json error body into a final error instead of crashing', async () => {
    stubFetch({ status: 400, text: '<html>bad request</html>' });

    await expect(createSendgridTransport(config).send(message)).rejects.toMatchObject({
      message: 'SendGrid rejected the message',
      options: { retryable: false },
    });
  });

  it('reports an unreachable probe as retryable instead of a failed credential', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await expect(createSendgridTransport(config).verify()).rejects.toMatchObject({
      options: { retryable: true },
    });
  });

  it('keeps a rejected probe final on 401', async () => {
    stubFetch({ status: 401, text: '' });

    await expect(createSendgridTransport(config).verify()).rejects.toMatchObject({
      options: { retryable: false, statusCode: 401 },
    });
  });
});
