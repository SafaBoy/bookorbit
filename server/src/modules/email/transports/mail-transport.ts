import type { EmailProviderKind } from '@bookorbit/types';
import type { Readable } from 'node:stream';

export interface OutboundMailMessage {
  from: { name?: string | null; address: string };
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: Array<{ filename: string; contentType?: string; open(): Promise<Readable> }>;
}

export interface MailSendResult {
  messageId: string | null;
  providerResponse: string | null;
}

export interface MailTransport {
  readonly kind: EmailProviderKind;
  send(message: OutboundMailMessage): Promise<MailSendResult>;
  verify(): Promise<void>;
}

export interface TransportConfig {
  kind: EmailProviderKind;
  fromName: string | null;
  fromAddress: string | null;
  host: string;
  port: number;
  username: string | null;
  password: string | null;
  auth: boolean;
  ssl: boolean;
  startTls: boolean;
  tlsRejectUnauthorized: boolean;
  apiDomain: string | null;
  apiRegion: string | null;
}

export class MailTransportError extends Error {
  readonly options: { retryable: boolean; indeterminate?: boolean; statusCode?: number };

  constructor(message: string, options: { retryable: boolean; indeterminate?: boolean; statusCode?: number }) {
    super(message);
    this.name = 'MailTransportError';
    this.options = options;
  }
}
