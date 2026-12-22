import { Readable } from 'node:stream';

import { createBrevoTransport } from './brevo.mail-transport';
import type { OutboundMailMessage, TransportConfig } from './mail-transport';

const config: TransportConfig = {
  kind: 'brevo',
  fromName: 'Reader',
  fromAddress: 'r@x.dev',
  host: '',
  port: 587,
  username: null,
  password: 'xkeysib-1',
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

describe('createBrevoTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the transactional payload with the api-key header', async () => {
    const fetchMock = stubFetch({ status: 201, text: JSON.stringify({ messageId: '<b@x>' }) });

    const result = await createBrevoTransport(config).send(message);

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.brevo.com/v3/smtp/email');
    const init = fetchMock.mock.calls[0][1];
    expect(init.headers['api-key']).toBe('xkeysib-1');
    const body = JSON.parse(init.body);
    expect(body.sender).toEqual({ name: 'Reader', email: 'r@x.dev' });
    expect(body.to).toEqual([{ email: 'to@x.dev' }]);
    expect(body.subject).toBe('Hello');
    expect(body.textContent).toBe('Body');
    expect(body.htmlContent).toBe('<p>Body</p>');
    expect(body.attachment[0]).toEqual({ name: 'book.epub', content: Buffer.from('book').toString('base64') });
    expect(result.messageId).toBe('<b@x>');
  });

  it('is final with the provider message on 400', async () => {
    stubFetch({ status: 400, text: JSON.stringify({ message: 'invalid sender' }) });

    await expect(createBrevoTransport(config).send(message)).rejects.toMatchObject({
      message: 'invalid sender',
      options: { retryable: false, statusCode: 400 },
    });
  });

  it('is retryable on 429', async () => {
    stubFetch({ status: 429, text: JSON.stringify({ message: 'rate limited' }) });

    await expect(createBrevoTransport(config).send(message)).rejects.toMatchObject({
      options: { retryable: true, statusCode: 429 },
    });
  });
});
