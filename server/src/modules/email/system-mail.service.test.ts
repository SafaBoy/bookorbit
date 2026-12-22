import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';

import { EmailEncryptionService } from './email-encryption.service';
import { EmailProviderRepository } from './email-provider.repository';
import { EmailTransportService } from './email-transport.service';
import { SystemMailService } from './system-mail.service';

describe('SystemMailService', () => {
  let service: SystemMailService;
  let repo: { findSystemProvider: ReturnType<typeof vi.fn> };
  let encryption: { decrypt: ReturnType<typeof vi.fn> };
  let transport: { createTransport: ReturnType<typeof vi.fn> };
  let config: { get: ReturnType<typeof vi.fn> };
  let mailTransport: { send: ReturnType<typeof vi.fn> };

  const provider = {
    id: 3,
    providerType: 'smtp',
    host: 'smtp.example.com',
    port: 587,
    username: 'smtp-user',
    passwordEnc: 'enc-password',
    apiDomain: null,
    apiRegion: null,
    auth: true,
    ssl: false,
    startTls: true,
    tlsRejectUnauthorized: true,
    fromName: 'BookOrbit',
    fromAddress: 'no-reply@example.com',
  };

  beforeEach(async () => {
    mailTransport = {
      send: vi.fn().mockResolvedValue({ messageId: 'abc123', providerResponse: null }),
    };
    repo = {
      findSystemProvider: vi.fn().mockResolvedValue([provider]),
    };
    encryption = {
      decrypt: vi.fn().mockReturnValue('decrypted-password'),
    };
    transport = {
      createTransport: vi.fn().mockReturnValue(mailTransport),
    };
    config = {
      get: vi.fn((key: string) => {
        if (key === 'app.appUrl') return 'http://localhost:3000/';
        if (key === 'app.nodeEnv') return 'test';
        return undefined;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SystemMailService,
        { provide: EmailProviderRepository, useValue: repo },
        { provide: EmailEncryptionService, useValue: encryption },
        { provide: EmailTransportService, useValue: transport },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();

    service = module.get<SystemMailService>(SystemMailService);
  });

  it('reports configured when a system provider exists', async () => {
    await expect(service.isConfigured()).resolves.toBe(true);
  });

  it('reports not configured when no system provider exists', async () => {
    repo.findSystemProvider.mockResolvedValue([]);
    await expect(service.isConfigured()).resolves.toBe(false);
  });

  it('sends a password reset email using the configured provider', async () => {
    await service.sendPasswordReset('user@example.com', 'User', 'raw-token');

    expect(transport.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'smtp',
        host: 'smtp.example.com',
        port: 587,
        username: 'smtp-user',
        password: 'decrypted-password',
        auth: true,
        ssl: false,
        startTls: true,
        tlsRejectUnauthorized: true,
      }),
    );
    expect(mailTransport.send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: 'BookOrbit', address: 'no-reply@example.com' },
        to: 'user@example.com',
        subject: 'Reset your password',
      }),
    );
    expect(mailTransport.send).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('http://localhost:3000/reset-password?token=raw-token'),
      }),
    );
  });

  it('throws when no system provider is configured at send time', async () => {
    repo.findSystemProvider.mockResolvedValue([]);
    await expect(service.sendPasswordReset('user@example.com', 'User', 'raw-token')).rejects.toThrow(ServiceUnavailableException);
    expect(transport.createTransport).not.toHaveBeenCalled();
  });

  it('throws when SMTP delivery fails', async () => {
    mailTransport.send.mockRejectedValue(new Error('smtp timeout'));
    await expect(service.sendPasswordReset('user@example.com', 'User', 'raw-token')).rejects.toThrow(ServiceUnavailableException);
  });
});
