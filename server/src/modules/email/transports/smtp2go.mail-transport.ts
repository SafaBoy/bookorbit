import { MailTransportError, type MailTransport, type OutboundMailMessage, type TransportConfig } from './mail-transport';
import { encodeAttachments, httpTransportError, MailTransportProbeUnavailableError, postJson, providerMessage } from './mail-transport.utils';

const SMTP2GO_URL = 'https://api.smtp2go.com/v3/email/send';

interface Smtp2goData {
  succeeded?: boolean;
  error?: string;
  email_id?: string;
}

export function createSmtp2goTransport(config: TransportConfig): MailTransport {
  return {
    kind: 'smtp2go',
    async send(message: OutboundMailMessage) {
      const attachments = await encodeAttachments(message.attachments);
      const from = message.from.name ? message.from.name + ' <' + message.from.address + '>' : message.from.address;
      const response = await postJson({
        url: SMTP2GO_URL,
        headers: { 'X-Smtp2go-Api-Key': config.password ?? '' },
        body: {
          sender: from,
          to: [message.to],
          subject: message.subject,
          text_body: message.text,
          ...(message.html ? { html_body: message.html } : {}),
          ...(attachments.length > 0
            ? {
                attachments: attachments.map((attachment) => ({
                  filename: attachment.filename,
                  fileblob: attachment.content,
                  mimetype: attachment.contentType,
                })),
              }
            : {}),
        },
      });

      const data = (response.body as { data?: Smtp2goData } | null)?.data;

      if (response.status < 200 || response.status >= 300) {
        throw httpTransportError(response.status, providerMessage(data?.error, 'SMTP2GO rejected the message'));
      }

      if (!data || data.succeeded !== true) {
        throw new MailTransportError(providerMessage(data?.error, 'SMTP2GO rejected the message'), { retryable: false });
      }

      return { messageId: data.email_id ?? null, providerResponse: response.text || null };
    },
    verify(): Promise<void> {
      return Promise.reject(new MailTransportProbeUnavailableError('SMTP2GO has no verification probe'));
    },
  };
}
