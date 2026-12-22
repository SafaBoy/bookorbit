import type { MailTransport, OutboundMailMessage, TransportConfig } from './mail-transport';
import { encodeAttachments, httpTransportError, postJson, providerMessage } from './mail-transport.utils';

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const BREVO_ACCOUNT_URL = 'https://api.brevo.com/v3/account';
const REQUEST_TIMEOUT_MS = 120_000;

export function createBrevoTransport(config: TransportConfig): MailTransport {
  return {
    kind: 'brevo',
    async send(message: OutboundMailMessage) {
      const attachments = await encodeAttachments(message.attachments);
      const response = await postJson({
        url: BREVO_URL,
        headers: { 'api-key': config.password ?? '' },
        body: {
          sender: { email: message.from.address, ...(message.from.name ? { name: message.from.name } : {}) },
          to: [{ email: message.to }],
          subject: message.subject,
          textContent: message.text,
          ...(message.html ? { htmlContent: message.html } : {}),
          ...(attachments.length > 0
            ? { attachment: attachments.map((attachment) => ({ name: attachment.filename, content: attachment.content })) }
            : {}),
        },
      });

      if (response.status < 200 || response.status >= 300) {
        throw httpTransportError(response.status, providerMessage(response.body, 'Brevo rejected the message'));
      }

      const body = response.body as { messageId?: unknown } | null;
      return { messageId: typeof body?.messageId === 'string' ? body.messageId : null, providerResponse: response.text || null };
    },
    async verify() {
      const response = await fetch(BREVO_ACCOUNT_URL, {
        headers: { 'api-key': config.password ?? '' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw httpTransportError(response.status, 'Brevo rejected the API key');
      }
    },
  };
}
