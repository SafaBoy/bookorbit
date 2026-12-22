import { Readable } from 'node:stream';

import { createSmtpTransport } from './smtp.mail-transport';
import type { OutboundMailMessage } from './mail-transport';

const message: OutboundMailMessage = {
  from: { name: 'Reader', address: 'r@x.dev' },
  to: 'to@x.dev',
  subject: 'Hello',
  text: 'Body',
};

describe('createSmtpTransport', () => {
  it('rethrows the nodemailer error unchanged so its command survives', async () => {
    const transporter = {
      sendMail: vi.fn().mockRejectedValue(Object.assign(new Error('bad'), { command: 'DATA' })),
      verify: vi.fn(),
    };
    const transport = createSmtpTransport(transporter as never);

    await expect(transport.send(message)).rejects.toMatchObject({ command: 'DATA' });
  });

  it('passes from, to, subject, text and opened attachment streams to nodemailer', async () => {
    const stream = Readable.from('book');
    const open = vi.fn().mockResolvedValue(stream);
    const sendMail = vi.fn().mockResolvedValue({ messageId: 'm-1', response: '250 ok' });
    const transport = createSmtpTransport({ sendMail, verify: vi.fn() } as never);

    const result = await transport.send({
      ...message,
      attachments: [{ filename: 'book.epub', contentType: 'application/epub+zip', open }],
    });

    expect(sendMail).toHaveBeenCalledWith({
      from: 'Reader <r@x.dev>',
      to: 'to@x.dev',
      subject: 'Hello',
      text: 'Body',
      attachments: [{ filename: 'book.epub', contentType: 'application/epub+zip', content: stream }],
    });
    expect(open).toHaveBeenCalled();
    expect(result).toEqual({ messageId: 'm-1', providerResponse: '250 ok' });
  });
});
