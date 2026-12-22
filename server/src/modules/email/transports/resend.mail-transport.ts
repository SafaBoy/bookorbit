import type { MailTransport, OutboundMailMessage, TransportConfig } from './mail-transport';
import { encodeAttachments, httpTransportError, postJson, providerMessage } from './mail-transport.utils';

const RESEND_URL = 'https://api.resend.com/emails';

export function createResendTransport(config: TransportConfig): MailTransport {
  return {
    kind: 'resend',
    async send(message: OutboundMailMessage) {
      const attachments = await encodeAttachments(message.attachments);
      const from = message.from.name ? message.from.name + ' <' + message.from.address + '>' : message.from.address;
      const response = await postJson({
        url: RESEND_URL,
        headers: { authorization: 'Bearer ' + (config.password ?? '') },
        body: {
          from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
          ...(attachments.length > 0
            ? {
                attachments: attachments.map((attachment) => ({
                  filename: attachment.filename,
                  content: attachment.content,
                })),
              }
            : {}),
        },
      });

      if (response.status < 200 || response.status >= 300) {
        throw httpTransportError(response.status, providerMessage(response.body, 'Resend rejected the message'));
      }

      const id = (response.body as { id?: string } | null)?.id ?? null;
      return { messageId: id, providerResponse: response.text || null };
    },
    async verify() {
      const response = await fetch('https://api.resend.com/domains', {
        headers: { authorization: 'Bearer ' + (config.password ?? '') },
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) {
        throw httpTransportError(response.status, 'Resend rejected the API key');
      }
    },
  };
}
