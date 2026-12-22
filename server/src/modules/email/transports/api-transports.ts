import type { EmailProviderKind } from '@bookorbit/types';

import { MailTransportError, type MailTransport, type TransportConfig } from './mail-transport';
import { createBrevoTransport } from './brevo.mail-transport';
import { createMailersendTransport } from './mailersend.mail-transport';
import { createMailgunTransport } from './mailgun.mail-transport';
import { createMailjetTransport } from './mailjet.mail-transport';
import { createPostmarkTransport } from './postmark.mail-transport';
import { createResendTransport } from './resend.mail-transport';
import { createSendgridTransport } from './sendgrid.mail-transport';
import { createSesTransport } from './ses.mail-transport';
import { createSmtp2goTransport } from './smtp2go.mail-transport';

type ApiTransportFactory = (config: TransportConfig) => MailTransport;

const API_TRANSPORTS: Partial<Record<EmailProviderKind, ApiTransportFactory>> = {
  sendgrid: createSendgridTransport,
  smtp2go: createSmtp2goTransport,
  resend: createResendTransport,
  brevo: createBrevoTransport,
  mailgun: createMailgunTransport,
  postmark: createPostmarkTransport,
  mailersend: createMailersendTransport,
  mailjet: createMailjetTransport,
  ses: createSesTransport,
};

export function createApiTransport(config: TransportConfig): MailTransport {
  const factory = API_TRANSPORTS[config.kind];
  if (!factory) throw new MailTransportError('No transport for ' + config.kind, { retryable: false });
  return factory(config);
}
