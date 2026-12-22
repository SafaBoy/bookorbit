import { type MailSendResult, type MailTransport, type OutboundMailMessage, type TransportConfig } from './mail-transport';
import { encodeAttachments, httpTransportError, postJson, providerMessage } from './mail-transport.utils';

const MAILERSEND_URL = 'https://api.mailersend.com/v1/email';
const MAILERSEND_DOMAINS_URL = 'https://api.mailersend.com/v1/domains';
const REQUEST_TIMEOUT_MS = 120_000;

export function createMailersendTransport(config: TransportConfig): MailTransport {
  const token = config.password ?? '';

  return {
    kind: 'mailersend',
    async send(message: OutboundMailMessage): Promise<MailSendResult> {
      const attachments = await encodeAttachments(message.attachments);
      const response = await postJson({
        url: MAILERSEND_URL,
        headers: { authorization: 'Bearer ' + token },
        body: {
          from: { email: message.from.address, ...(message.from.name ? { name: message.from.name } : {}) },
          to: [{ email: message.to }],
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
        throw httpTransportError(response.status, providerMessage(response.body, 'MailerSend rejected the message'));
      }

      return { messageId: response.headers['x-message-id'] ?? null, providerResponse: response.text || null };
    },
    async verify() {
      const response = await fetch(MAILERSEND_DOMAINS_URL, {
        headers: { authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw httpTransportError(response.status, 'MailerSend rejected the API token');
      }
    },
  };
}
