import { createSmtp2goTransport } from './smtp2go.mail-transport';
import type { OutboundMailMessage, TransportConfig } from './mail-transport';

const config: TransportConfig = {
  kind: 'smtp2go',
  fromName: 'Reader',
  fromAddress: 'r@x.dev',
  host: '',
  port: 587,
  username: null,
  password: 'api-key',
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

describe('createSmtp2goTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fails when HTTP 200 carries a provider error', async () => {
    stubFetch(200, { data: { succeeded: false, error: 'Sender not verified' } });

    await expect(createSmtp2goTransport(config).send(message)).rejects.toThrow('Sender not verified');
  });

  it('sends with the api key header and returns the email id', async () => {
    const fetchMock = stubFetch(200, { data: { succeeded: true, email_id: 's2g-1' } });

    const result = await createSmtp2goTransport(config).send(message);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.smtp2go.com/v3/email/send',
      expect.objectContaining({ headers: expect.objectContaining({ 'X-Smtp2go-Api-Key': 'api-key' }) }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ sender: 'Reader <r@x.dev>', to: ['to@x.dev'], subject: 'Hello', text_body: 'Body' });
    expect(result).toMatchObject({ messageId: 's2g-1' });
  });

  it('is final with the provider message on 401', async () => {
    stubFetch(401, { data: { error: 'invalid key' } });

    await expect(createSmtp2goTransport(config).send(message)).rejects.toMatchObject({
      message: 'invalid key',
      options: { retryable: false, statusCode: 401 },
    });
  });

  it('reports that no verification probe exists', async () => {
    await expect(createSmtp2goTransport(config).verify()).rejects.toMatchObject({
      name: 'MailTransportProbeUnavailableError',
    });
  });
});
