import { MailTransportError, type MailTransport, type OutboundMailMessage, type TransportConfig } from './mail-transport';
import { httpTransportError, providerMessage, readAttachmentStream } from './mail-transport.utils';

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;

function hostFor(config: TransportConfig): string {
  return config.apiRegion === 'eu' ? 'api.eu.mailgun.net' : 'api.mailgun.net';
}

function basicAuth(password: string | null): string {
  return 'Basic ' + Buffer.from('api:' + (password ?? '')).toString('base64');
}

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function createMailgunTransport(config: TransportConfig): MailTransport {
  return {
    kind: 'mailgun',
    async send(message: OutboundMailMessage) {
      if (!config.apiDomain) {
        throw new MailTransportError('Mailgun requires a sending domain', { retryable: false });
      }

      const form = new FormData();
      form.append('from', message.from.name ? message.from.name + ' <' + message.from.address + '>' : message.from.address);
      form.append('to', message.to);
      form.append('subject', message.subject);
      form.append('text', message.text);
      if (message.html) form.append('html', message.html);
      for (const attachment of message.attachments ?? []) {
        const buffer = await readAttachmentStream(await attachment.open(), MAX_ATTACHMENT_BYTES);
        form.append(
          'attachment',
          new Blob([new Uint8Array(buffer)], { type: attachment.contentType ?? 'application/octet-stream' }),
          attachment.filename,
        );
      }

      let response: Response;
      try {
        response = await fetch('https://' + hostFor(config) + '/v3/' + config.apiDomain + '/messages', {
          method: 'POST',
          headers: { authorization: basicAuth(config.password) },
          body: form,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
          throw new MailTransportError('Provider took too long', { retryable: false, indeterminate: true });
        }
        throw new MailTransportError(error instanceof Error ? error.message : 'Network error', { retryable: true });
      }

      const text = await response.text();
      if (response.status < 200 || response.status >= 300) {
        throw httpTransportError(response.status, providerMessage(parseBody(text), 'Mailgun rejected the message'));
      }
      const body = parseBody(text) as { id?: unknown } | null;
      return { messageId: typeof body?.id === 'string' ? body.id : null, providerResponse: text || null };
    },
    async verify() {
      const response = await fetch('https://' + hostFor(config) + '/v3/domains', {
        headers: { authorization: basicAuth(config.password) },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw httpTransportError(response.status, 'Mailgun rejected the credentials');
      }
    },
  };
}
