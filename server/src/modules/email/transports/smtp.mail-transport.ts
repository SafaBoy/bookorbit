import type { Transporter } from 'nodemailer';

import type { MailSendResult, MailTransport, OutboundMailMessage } from './mail-transport';

function formatFrom(from: OutboundMailMessage['from']): string {
  return from.name ? `${from.name} <${from.address}>` : from.address;
}

export function createSmtpTransport(transporter: Transporter): MailTransport {
  return {
    kind: 'smtp',
    async send(message: OutboundMailMessage): Promise<MailSendResult> {
      const attachments = message.attachments
        ? await Promise.all(
            message.attachments.map(async (attachment) => ({
              filename: attachment.filename,
              ...(attachment.contentType ? { contentType: attachment.contentType } : {}),
              content: await attachment.open(),
            })),
          )
        : undefined;
      const info = await transporter.sendMail({
        ...(message.from.address ? { from: formatFrom(message.from) } : {}),
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(attachments ? { attachments } : {}),
      });
      return { messageId: info.messageId ?? null, providerResponse: info.response ?? null };
    },
    async verify(): Promise<void> {
      await transporter.verify();
    },
  };
}
