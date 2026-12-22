import { GetAccountCommand, SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import MailComposer from 'nodemailer/lib/mail-composer';

import { MailTransportError, type MailSendResult, type MailTransport, type OutboundMailMessage, type TransportConfig } from './mail-transport';
import { httpTransportError, readAttachmentStream } from './mail-transport.utils';

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export interface SesClientLike {
  send(command: SendEmailCommand | GetAccountCommand): Promise<unknown>;
}

export type SesClientFactory = (options: { region: string; credentials: { accessKeyId: string; secretAccessKey: string } }) => SesClientLike;

function toSesError(error: unknown): MailTransportError {
  if (error instanceof MailTransportError) return error;
  const name = error instanceof Error ? error.name : 'UnknownError';
  const message = error instanceof Error ? error.message : 'SES rejected the message';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new MailTransportError('Provider took too long', { retryable: false, indeterminate: true });
  }
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
  if (status) return httpTransportError(status, message);
  if (/throttl/i.test(name)) return new MailTransportError(message, { retryable: true });
  return new MailTransportError(message, { retryable: true });
}

export function createSesTransport(
  config: TransportConfig,
  clientFactory: SesClientFactory = (options) => new SESv2Client(options) as unknown as SesClientLike,
): MailTransport {
  const buildClient = (): SesClientLike => {
    if (!config.apiRegion) {
      throw new MailTransportError('SES requires a region', { retryable: false });
    }
    if (!config.username || !config.password) {
      throw new MailTransportError('SES requires an access key id and a secret key', { retryable: false });
    }
    return clientFactory({
      region: config.apiRegion,
      credentials: { accessKeyId: config.username, secretAccessKey: config.password },
    });
  };

  return {
    kind: 'ses',
    async send(message: OutboundMailMessage): Promise<MailSendResult> {
      const client = buildClient();
      const attachments: Array<{ filename: string; content: Buffer; contentType?: string }> = [];
      for (const attachment of message.attachments ?? []) {
        const content = await readAttachmentStream(await attachment.open(), MAX_ATTACHMENT_BYTES);
        attachments.push({ filename: attachment.filename, content, contentType: attachment.contentType });
      }
      const composer = new MailComposer({
        from: message.from.name ? message.from.name + ' <' + message.from.address + '>' : message.from.address,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      const raw = await composer.compile().build();
      try {
        const result = (await client.send(
          new SendEmailCommand({
            FromEmailAddress: message.from.name ? message.from.name + ' <' + message.from.address + '>' : message.from.address,
            Destination: { ToAddresses: [message.to] },
            Content: { Raw: { Data: raw } },
          }),
        )) as { MessageId?: string } | undefined;
        return { messageId: result?.MessageId ?? null, providerResponse: null };
      } catch (error) {
        throw toSesError(error);
      }
    },
    async verify() {
      const client = buildClient();
      try {
        await client.send(new GetAccountCommand({}));
      } catch (error) {
        throw toSesError(error);
      }
    },
  };
}
