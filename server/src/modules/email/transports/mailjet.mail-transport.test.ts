import { Readable } from 'node:stream';

import { createMailjetTransport } from './mailjet.mail-transport';
import type { OutboundMailMessage, TransportConfig } from './mail-transport';

const config: TransportConfig = {
  kind: 'mailjet',
  fromName: 'Reader',
  fromAddress: 'r@x.dev',
  host: '',
  port: 587,
  username: 'key-id',
  password: 'secret-key',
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

describe('createMailjetTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts Messages[] with basic auth from the key id and secret', async () => {
    const fetchMock = stubFetch({
      status: 200,
      text: JSON.stringify({ Messages: [{ Status: 'success', To: [{ MessageID: 'mj-1' }] }] }),
    });

    const result = await createMailjetTransport(config).send(message);

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.mailjet.com/v3.1/send');
    const init = fetchMock.mock.calls[0][1];
    expect(init.headers.authorization).toBe('Basic ' + Buffer.from('key-id:secret-key').toString('base64'));
    const body = JSON.parse(init.body);
    expect(body.Messages[0].From).toEqual({ Email: 'r@x.dev', Name: 'Reader' });
    expect(body.Messages[0].To).toEqual([{ Email: 'to@x.dev' }]);
    expect(body.Messages[0].Subject).toBe('Hello');
    expect(body.Messages[0].TextPart).toBe('Body');
    expect(body.Messages[0].HTMLPart).toBe('<p>Body</p>');
    expect(body.Messages[0].Attachments[0]).toEqual({
      ContentType: 'application/epub+zip',
      Filename: 'book.epub',
      Base64Content: Buffer.from('book').toString('base64'),
    });
    expect(result.messageId).toBe('mj-1');
  });

  it('is final with the ErrorMessage on 401', async () => {
    stubFetch({ status: 401, text: JSON.stringify({ ErrorMessage: 'Invalid credentials' }) });

    await expect(createMailjetTransport(config).send(message)).rejects.toMatchObject({
      message: 'Invalid credentials',
      options: { retryable: false, statusCode: 401 },
    });
  });

  it('is final when a 200 response carries a per-message error', async () => {
    stubFetch({
      status: 200,
      text: JSON.stringify({ Messages: [{ Status: 'error', Errors: [{ ErrorCode: 'mj-0002', ErrorMessage: 'From is missing' }] }] }),
    });

    await expect(createMailjetTransport(config).send(message)).rejects.toMatchObject({
      message: 'From is missing',
      options: { retryable: false },
    });
  });

  it('is retryable on 429', async () => {
    stubFetch({ status: 429, text: JSON.stringify({ ErrorMessage: 'rate limited' }) });

    await expect(createMailjetTransport(config).send(message)).rejects.toMatchObject({
      options: { retryable: true, statusCode: 429 },
    });
  });
});
