import type { MailTransport, OutboundMailMessage, TransportConfig } from './mail-transport';
import { encodeAttachments, httpTransportError, postJson, providerMessage } from './mail-transport.utils';

const POSTMARK_URL = 'https://api.postmarkapp.com/email';
const POSTMARK_SERVER_URL = 'https://api.postmarkapp.com/server';
const REQUEST_TIMEOUT_MS = 120_000;

export function createPostmarkTransport(config: TransportConfig): MailTransport {
  const token = config.password ?? '';
  return {
    kind: 'postmark',
    async send(message: OutboundMailMessage) {
      const attachments = await encodeAttachments(message.attachments);
      const response = await postJson({
        url: POSTMARK_URL,
        headers: { 'x-postmark-server-token': token },
        body: {
          From: message.from.name ? message.from.name + ' <' + message.from.address + '>' : message.from.address,
          To: message.to,
          Subject: message.subject,
          TextBody: message.text,
          ...(message.html ? { HtmlBody: message.html } : {}),
          ...(attachments.length > 0
            ? {
                Attachments: attachments.map((attachment) => ({
                  Name: attachment.filename,
                  Content: attachment.content,
                  ContentType: attachment.contentType ?? 'application/octet-stream',
                })),
              }
            : {}),
        },
      });

      if (response.status < 200 || response.status >= 300) {
        throw httpTransportError(response.status, providerMessage(response.body, 'Postmark rejected the message'));
      }

      const body = response.body as { MessageID?: unknown } | null;
      return { messageId: typeof body?.MessageID === 'string' ? body.MessageID : null, providerResponse: response.text || null };
    },
    async verify() {
      const response = await fetch(POSTMARK_SERVER_URL, {
        headers: { 'x-postmark-server-token': token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw httpTransportError(response.status, 'Postmark rejected the server token');
      }
    },
  };
}
