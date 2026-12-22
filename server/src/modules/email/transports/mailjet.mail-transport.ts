import { type MailSendResult, type MailTransport, type OutboundMailMessage, type TransportConfig } from './mail-transport';
import { encodeAttachments, httpTransportError, postJson, providerMessage, probeFetch } from './mail-transport.utils';

const MAILJET_URL = 'https://api.mailjet.com/v3.1/send';
const MAILJET_APIKEYS_URL = 'https://api.mailjet.com/v3/REST/apikey';

function mailjetMessage(body: unknown): string {
  const record = body as { ErrorMessage?: unknown; Messages?: Array<{ Errors?: Array<{ ErrorMessage?: unknown }> }> } | null;
  const direct = record?.ErrorMessage;
  if (typeof direct === 'string' && direct.trim()) return direct;
  const nested = record?.Messages?.[0]?.Errors?.[0]?.ErrorMessage;
  if (typeof nested === 'string' && nested.trim()) return nested;
  return providerMessage(body, 'Mailjet rejected the message');
}

export function createMailjetTransport(config: TransportConfig): MailTransport {
  const authorization = 'Basic ' + Buffer.from((config.username ?? '') + ':' + (config.password ?? '')).toString('base64');

  return {
    kind: 'mailjet',
    async send(message: OutboundMailMessage): Promise<MailSendResult> {
      const attachments = await encodeAttachments(message.attachments);
      const response = await postJson({
        url: MAILJET_URL,
        headers: { authorization },
        body: {
          Messages: [
            {
              From: {
                Email: message.from.address,
                ...(message.from.name ? { Name: message.from.name } : {}),
              },
              To: [{ Email: message.to }],
              Subject: message.subject,
              TextPart: message.text,
              ...(message.html ? { HTMLPart: message.html } : {}),
              ...(attachments.length > 0
                ? {
                    Attachments: attachments.map((attachment) => ({
                      ContentType: attachment.contentType,
                      Filename: attachment.filename,
                      Base64Content: attachment.content,
                    })),
                  }
                : {}),
            },
          ],
        },
      });

      const body = response.body as {
        Messages?: Array<{ Status?: unknown; To?: Array<{ MessageID?: unknown }> }>;
      } | null;
      const firstMessage = body?.Messages?.[0];

      if (response.status < 200 || response.status >= 300) {
        throw httpTransportError(response.status, mailjetMessage(response.body));
      }
      if (firstMessage && typeof firstMessage.Status === 'string' && firstMessage.Status !== 'success') {
        throw httpTransportError(422, mailjetMessage(response.body));
      }

      const messageId = firstMessage?.To?.[0]?.MessageID;
      return { messageId: typeof messageId === 'string' ? messageId : null, providerResponse: response.text || null };
    },
    async verify() {
      const response = await probeFetch(MAILJET_APIKEYS_URL, {
        headers: { authorization },
      });
      if (!response.ok) {
        throw httpTransportError(response.status, 'Mailjet rejected the API key');
      }
    },
  };
}
