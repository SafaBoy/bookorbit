import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import type { OutboundMailMessage, TransportConfig } from './mail-transport';
import { createSesTransport } from './ses.mail-transport';

const config: TransportConfig = {
  kind: 'ses',
  fromName: 'BookOrbit',
  fromAddress: 'books@x.dev',
  host: '',
  port: 587,
  username: 'row-key',
  password: 'row-secret',
  auth: true,
  ssl: false,
  startTls: true,
  tlsRejectUnauthorized: true,
  apiDomain: null,
  apiRegion: 'eu-west-1',
};

const message: OutboundMailMessage = {
  from: { name: 'Reader', address: 'r@x.dev' },
  to: 'to@x.dev',
  subject: 'Your book',
  text: 'Here it is',
  html: '<p>Here it is</p>',
};

describe('ses mail transport', () => {
  it('builds the client from the provider row only, never the process env chain', async () => {
    process.env.AWS_ACCESS_KEY_ID = 'env-key';
    try {
      const send = vi.fn().mockResolvedValue({ MessageId: 'ses-1' });
      const client = vi.fn(() => ({ send }));
      const transport = createSesTransport({ ...config, apiRegion: 'eu-west-1', username: 'row-key', password: 'row-secret' }, client);
      await transport.send(message);
      expect(client).toHaveBeenCalledWith(
        expect.objectContaining({
          region: 'eu-west-1',
          credentials: { accessKeyId: 'row-key', secretAccessKey: 'row-secret' },
        }),
      );
    } finally {
      delete process.env.AWS_ACCESS_KEY_ID;
    }
  });

  it('sends a raw MIME message carrying the html part and attachments', async () => {
    const send = vi.fn().mockResolvedValue({ MessageId: 'ses-2' });
    const transport = createSesTransport(config, () => ({ send }));
    await transport.send({
      ...message,
      attachments: [
        { filename: 'book.epub', contentType: 'application/epub+zip', open: () => Promise.resolve(Readable.from(Buffer.from('PK-book'))) },
      ],
    });
    const command = send.mock.calls[0][0] as {
      input: { Content: { Raw: { Data: Uint8Array } }; FromEmailAddress?: string; Destination?: { ToAddresses?: string[] } };
    };
    const raw = Buffer.from(command.input.Content.Raw.Data).toString('latin1');
    expect(raw).toContain('book.epub');
    expect(raw).toContain('text/html');
    expect(command.input.FromEmailAddress).toBe('Reader <r@x.dev>');
    expect(command.input.Destination?.ToAddresses).toEqual(['to@x.dev']);
  });

  it('rejects before creating a client when the region is missing', async () => {
    const client = vi.fn(() => ({ send: vi.fn() }));
    const transport = createSesTransport({ ...config, apiRegion: null }, client);
    await expect(transport.send(message)).rejects.toMatchObject({ options: { retryable: false } });
    expect(client).not.toHaveBeenCalled();
  });

  it('verifies through the account command', async () => {
    const send = vi.fn().mockResolvedValue({});
    const transport = createSesTransport(config, () => ({ send }));
    await transport.verify();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
