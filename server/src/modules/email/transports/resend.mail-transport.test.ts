import { Readable } from 'node:stream';

import { createResendTransport } from './resend.mail-transport';
import type { OutboundMailMessage, TransportConfig } from './mail-transport';

const config: TransportConfig = {
  kind: 'resend',
  fromName: 'Reader',
  fromAddress: 'r@x.dev',
  host: '',
  port: 587,
  username: null,
  password: 're_key',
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

function stubFetch(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    status,
    text: () => Promise.resolve(JSON.stringify(body)),
    headers: new Headers(),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('createResendTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the payload with bearer auth and returns the id', async () => {
    const fetchMock = stubFetch(200, { id: 're-1' });

    const result = await createResendTransport(config).send(message);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.resend.com/emails',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer re_key' }) }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      from: 'Reader <r@x.dev>',
      to: 'to@x.dev',
      subject: 'Hello',
      text: 'Body',
      html: '<p>Body</p>',
      attachments: [{ filename: 'book.epub', content: Buffer.from('book').toString('base64') }],
    });
    expect(result).toMatchObject({ messageId: 're-1' });
  });

  it('is final with the provider message on 422', async () => {
    stubFetch(422, { message: 'invalid from address', name: 'validation_error' });

    await expect(createResendTransport(config).send(message)).rejects.toMatchObject({
      message: 'invalid from address',
      options: { retryable: false, statusCode: 422 },
    });
  });

  it('is retryable on 500', async () => {
    stubFetch(500, { message: 'internal error' });

    await expect(createResendTransport(config).send(message)).rejects.toMatchObject({
      options: { retryable: true, statusCode: 500 },
    });
  });
});
