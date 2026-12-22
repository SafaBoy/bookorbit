import { Injectable } from '@nestjs/common';
import { isApiProviderKind } from '@bookorbit/types';
import * as nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import type { Transporter } from 'nodemailer';

import type { MailTransport, TransportConfig } from './transports/mail-transport';
import { createApiTransport } from './transports/api-transports';
import { createSmtpTransport } from './transports/smtp.mail-transport';

export interface SmtpConfig {
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
  fromName?: string | null;
  fromAddress?: string | null;
  auth: boolean;
  ssl: boolean;
  startTls: boolean;
  tlsRejectUnauthorized: boolean;
}

@Injectable()
export class EmailTransportService {
  buildTransporter(config: SmtpConfig): Transporter {
    const secure = config.ssl || config.port === 465;
    const requireTls = !secure && (config.startTls || config.port === 587);
    const username = config.username ?? undefined;
    const password = config.password ?? undefined;
    const auth = config.auth && username !== undefined && password !== undefined ? { user: username, pass: password } : undefined;
    const options: SMTPTransport.Options = {
      host: config.host,
      port: config.port,
      secure,
      requireTLS: requireTls,
      ...(auth ? { auth } : {}),
      ...(!config.tlsRejectUnauthorized ? { tls: { rejectUnauthorized: false } } : {}),
    };

    return nodemailer.createTransport(options);
  }

  async verifyTransporter(transporter: Transporter): Promise<void> {
    await transporter.verify();
  }

  createTransport(config: TransportConfig): MailTransport {
    if (!isApiProviderKind(config.kind)) {
      return createSmtpTransport(this.buildTransporter(config));
    }
    return createApiTransport(config);
  }
}
