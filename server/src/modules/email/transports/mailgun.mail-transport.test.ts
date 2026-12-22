import { Readable } from 'node:stream';

import { createMailgunTransport } from './mailgun.mail-transport';
import type { OutboundMailMessage, TransportConfig } from './mail-transport';

const config: TransportConfig = {
  kind: 'mailgun',
  fromName: 'Reader',
  fromAddress: 'r@x.dev',
  host: '',
  port: 587,
  username: 'api',
  password: 'key-secret',
  auth: true,
  ssl: false,
  startTls: true,
  tlsRejectUnauthorized: true,
  apiDomain: 'mg.example.com',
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
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('createMailgunTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects a missing sending domain before calling fetch', async () => {
    const fetchMock = stubFetch({ status: 200, text: '{}' });

    await expect(createMailgunTransport({ ...config, apiDomain: null }).send(message)).rejects.toMatchObject({
      options: { retryable: false },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the EU host when the region is eu', async () => {
    const fetchMock = stubFetch({ status: 200, text: JSON.stringify({ id: '<abc@mg.example.com>' }) });

    await createMailgunTransport({ ...config, apiRegion: 'eu' }).send(message);

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.eu.mailgun.net/v3/mg.example.com/messages');
  });

  it('posts multipart fields with basic auth and returns the message id', async () => {
    const fetchMock = stubFetch({ status: 200, text: JSON.stringify({ id: '<abc@mg.example.com>' }) });

    const result = await createMailgunTransport(config).send(message);

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.mailgun.net/v3/mg.example.com/messages');
    const init = fetchMock.mock.calls[0][1];
    expect(init.method).toBe('POST');
    expect(init.headers.authorization).toBe('Basic ' + Buffer.from('api:key-secret').toString('base64'));
    const body = init.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('from')).toBe('Reader <r@x.dev>');
    expect(body.get('to')).toBe('to@x.dev');
    expect(body.get('subject')).toBe('Hello');
    expect(body.get('text')).toBe('Body');
    expect(body.get('html')).toBe('<p>Body</p>');
    const attachment = body.get('attachment') as File;
    expect(attachment.name).toBe('book.epub');
    expect(await attachment.text()).toBe('book');
    expect(result.messageId).toBe('<abc@mg.example.com>');
  });

  it('is final with the provider message on 401', async () => {
    stubFetch({ status: 401, text: JSON.stringify({ message: 'Forbidden' }) });

    await expect(createMailgunTransport(config).send(message)).rejects.toMatchObject({
      message: 'Forbidden',
      options: { retryable: false, statusCode: 401 },
    });
  });
});
