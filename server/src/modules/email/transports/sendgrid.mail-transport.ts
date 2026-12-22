import type { MailTransport, OutboundMailMessage, TransportConfig } from './mail-transport';
import { encodeAttachments, httpTransportError, postJson, providerMessage } from './mail-transport.utils';

const SENDGRID_URL = 'https://api.sendgrid.com/v3/mail/send';

export function createSendgridTransport(config: TransportConfig): MailTransport {
  return {
    kind: 'sendgrid',
    async send(message: OutboundMailMessage) {
      const attachments = await encodeAttachments(message.attachments);
      const response = await postJson({
        url: SENDGRID_URL,
        headers: { authorization: 'Bearer ' + (config.password ?? '') },
        body: {
          personalizations: [{ to: [{ email: message.to }] }],
          from: { email: message.from.address, ...(message.from.name ? { name: message.from.name } : {}) },
          subject: message.subject,
          content: [{ type: 'text/plain', value: message.text }, ...(message.html ? [{ type: 'text/html', value: message.html }] : [])],
          ...(attachments.length > 0
            ? {
                attachments: attachments.map((attachment) => ({
                  filename: attachment.filename,
                  type: attachment.contentType,
                  content: attachment.content,
                  disposition: 'attachment',
                })),
              }
            : {}),
        },
      });

      if (response.status < 200 || response.status >= 300) {
        throw httpTransportError(response.status, providerMessage(response.body, 'SendGrid rejected the message'));
      }

      return { messageId: response.headers['x-message-id'] ?? null, providerResponse: response.text || null };
    },
    async verify() {
      const response = await fetch('https://api.sendgrid.com/v3/scopes', {
        headers: { authorization: 'Bearer ' + (config.password ?? '') },
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) {
        throw httpTransportError(response.status, 'SendGrid rejected the API key');
      }
    },
  };
}
