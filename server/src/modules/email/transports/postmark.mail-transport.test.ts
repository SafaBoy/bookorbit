import { Readable } from 'node:stream';

import { createPostmarkTransport } from './postmark.mail-transport';
import type { OutboundMailMessage, TransportConfig } from './mail-transport';

const config: TransportConfig = {
  kind: 'postmark',
  fromName: 'Reader',
  fromAddress: 'r@x.dev',
  host: '',
  port: 587,
  username: null,
  password: 'pm-token',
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

function stubFetch(response: { status: number; text: string }) {
  const fetchMock = vi.fn().mockResolvedValue({
    status: response.status,
    text: () => Promise.resolve(response.text),
    headers: new Headers(),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('createPostmarkTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the email payload with the server token', async () => {
    const fetchMock = stubFetch({ status: 200, text: JSON.stringify({ MessageID: 'pm-1' }) });

    const result = await createPostmarkTransport(config).send(message);

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.postmarkapp.com/email');
    const init = fetchMock.mock.calls[0][1];
    expect(init.headers['x-postmark-server-token']).toBe('pm-token');
    const body = JSON.parse(init.body);
    expect(body.From).toBe('Reader <r@x.dev>');
    expect(body.To).toBe('to@x.dev');
    expect(body.Subject).toBe('Hello');
    expect(body.TextBody).toBe('Body');
    expect(body.HtmlBody).toBe('<p>Body</p>');
    expect(body.Attachments[0]).toEqual({
      Name: 'book.epub',
      Content: Buffer.from('book').toString('base64'),
      ContentType: 'application/epub+zip',
    });
    expect(result.messageId).toBe('pm-1');
  });

  it('is final with the provider message on 401', async () => {
    stubFetch({ status: 401, text: JSON.stringify({ Message: 'bad token' }) });

    await expect(createPostmarkTransport(config).send(message)).rejects.toMatchObject({
      message: 'bad token',
      options: { retryable: false, statusCode: 401 },
    });
  });

  it('is retryable on 503', async () => {
    stubFetch({ status: 503, text: JSON.stringify({ Message: 'unavailable' }) });

    await expect(createPostmarkTransport(config).send(message)).rejects.toMatchObject({
      options: { retryable: true, statusCode: 503 },
    });
  });
});
