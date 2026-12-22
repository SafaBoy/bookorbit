import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EmailProviderService } from './email-provider.service';
import { EmailProviderRepository } from './email-provider.repository';
import { MailTransportError } from './transports/mail-transport';
import { MailTransportProbeUnavailableError } from './transports/mail-transport.utils';
import { EmailEncryptionService } from './email-encryption.service';
import { EmailTransportService } from './email-transport.service';
import { EmailPreferencesRepository } from './email-preferences.repository';
import type { RequestUser } from '../../common/types/request-user';
import { EMPTY_CONTENT_FILTER_RULES, Permission } from '@bookorbit/types';

describe('EmailProviderService', () => {
  let service: EmailProviderService;
  let repo: EmailProviderRepository;
  let encryption: EmailEncryptionService;
  let transport: EmailTransportService;
  let preferences: EmailPreferencesRepository;
  let mailTransport: { kind: 'smtp'; send: vi.Mock; verify: vi.Mock };

  const mockUser: RequestUser = {
    id: 1,
    username: 'testuser',
    name: 'Test User',
    email: 'test@example.com',
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'manual',
    permissions: [],

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };

  const mockAdmin: RequestUser = {
    ...mockUser,
    isSuperuser: true,

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };

  const mockEmailManager: RequestUser = {
    ...mockUser,
    permissions: [Permission.ManageEmail],
  };

  const mockProvider = {
    id: 10,
    userId: 1,
    name: 'Test SMTP',
    providerType: 'smtp',
    host: 'smtp.test.com',
    port: 587,
    username: 'testuser',
    passwordEnc: 'encrypted',
    apiDomain: null,
    apiRegion: null,
    fromAddress: 'books@test.com',
    isShared: false,
    isSystemProvider: false,
    auth: true,
    ssl: false,
    startTls: true,
    tlsRejectUnauthorized: true,
  };

  beforeEach(() => {
    repo = {
      findAllForUser: vi.fn().mockResolvedValue([mockProvider]),
      findById: vi.fn().mockResolvedValue([mockProvider]),
      findSharedDefault: vi.fn().mockResolvedValue([]),
      insert: vi.fn().mockResolvedValue([mockProvider]),
      update: vi.fn().mockResolvedValue([mockProvider]),
      delete: vi.fn(),
      recordTestResult: vi.fn().mockResolvedValue([mockProvider]),
      setSharedByOwner: vi.fn().mockResolvedValue([{ ...mockProvider, isShared: true }]),
      setSystemProvider: vi.fn().mockResolvedValue({ ...mockProvider, isSystemProvider: true }),
      clearSystemProvider: vi.fn(),
    } as unknown as EmailProviderRepository;

    encryption = {
      encrypt: vi.fn().mockReturnValue('encrypted'),
      decrypt: vi.fn().mockReturnValue('decrypted'),
    } as unknown as EmailEncryptionService;

    mailTransport = { kind: 'smtp', send: vi.fn(), verify: vi.fn().mockResolvedValue(undefined) };

    transport = {
      buildTransporter: vi.fn(),
      verifyTransporter: vi.fn(),
      createTransport: vi.fn().mockReturnValue(mailTransport),
    } as unknown as EmailTransportService;

    preferences = { setDefaults: vi.fn().mockResolvedValue({}) } as unknown as EmailPreferencesRepository;

    service = new EmailProviderService(repo, encryption, transport, preferences);
  });

  describe('findAll', () => {
    it('should return all providers for user sanitized', async () => {
      const result = await service.findAll(mockUser);
      expect(result).toHaveLength(1);
      expect(result[0]).not.toHaveProperty('passwordEnc');
      expect(result[0]).toHaveProperty('hasPassword', true);
    });
  });

  describe('create', () => {
    it('should encrypt password and insert provider', async () => {
      const dto = {
        name: 'New SMTP',
        host: 'new.test.com',
        port: 465,
        password: 'new-password',
        auth: true,
        ssl: true,
        startTls: false,
        tlsRejectUnauthorized: true,
      };
      await service.create(dto, mockUser);
      expect(encryption.encrypt).toHaveBeenCalledWith('new-password');
      expect(repo.insert).toHaveBeenCalled();
    });

    it('should persist tlsRejectUnauthorized=false when provided', async () => {
      const dto = { name: 'Self-Hosted', host: 'smtp.home.lan', port: 465, auth: true, ssl: true, startTls: false, tlsRejectUnauthorized: false };
      await service.create(dto, mockUser);
      expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({ tlsRejectUnauthorized: false }));
    });

    it('should map duplicate provider names to ConflictException', async () => {
      (repo.insert as vi.Mock).mockRejectedValue({ code: '23505' });
      const dto = {
        name: 'New SMTP',
        host: 'new.test.com',
        port: 465,
        password: 'new-password',
        auth: true,
        ssl: true,
        startTls: false,
        tlsRejectUnauthorized: true,
      };
      await expect(service.create(dto, mockUser)).rejects.toThrow(ConflictException);
    });
  });

  describe('findOne', () => {
    it('should return one provider sanitized', async () => {
      const result = await service.findOne(10, mockUser);
      expect(result.id).toBe(10);
      expect(result).not.toHaveProperty('passwordEnc');
    });
  });

  describe('update', () => {
    it('should encrypt new password if provided', async () => {
      const dto = { password: 'updated-pass' };
      const result = await service.update(10, dto, mockUser);
      expect(encryption.encrypt).toHaveBeenCalledWith('updated-pass');
      expect(repo.update).toHaveBeenCalledWith(10, 1, expect.objectContaining({ passwordEnc: 'encrypted' }));
      expect(result.id).toBe(10);
    });

    it('should patch tlsRejectUnauthorized when provided', async () => {
      await service.update(10, { tlsRejectUnauthorized: false }, mockUser);
      expect(repo.update).toHaveBeenCalledWith(10, 1, expect.objectContaining({ tlsRejectUnauthorized: false }));
    });

    it('should throw NotFoundException if update fails', async () => {
      (repo.update as vi.Mock).mockResolvedValue([]);
      await expect(service.update(10, {}, mockUser)).rejects.toThrow(NotFoundException);
    });

    it('should map duplicate provider names to ConflictException', async () => {
      (repo.update as vi.Mock).mockRejectedValue({ code: '23505' });
      await expect(service.update(10, { name: 'duplicate' }, mockUser)).rejects.toThrow(ConflictException);
    });
  });

  describe('remove', () => {
    it('should remove a provider', async () => {
      await service.remove(10, mockUser);
      expect(repo.delete).toHaveBeenCalledWith(10, 1);
    });

    it('should throw BadRequestException when provider is the system provider', async () => {
      (repo.findById as vi.Mock).mockResolvedValue([{ ...mockProvider, isSystemProvider: true }]);
      await expect(service.remove(10, mockUser)).rejects.toThrow(BadRequestException);
    });
  });

  describe('setDefault', () => {
    it('writes the preference, which is what sending reads', async () => {
      const result = await service.setDefault(10, mockUser);
      expect(preferences.setDefaults).toHaveBeenCalledWith(1, { defaultProviderId: 10 });
      expect(result.id).toBe(10);
    });

    it('refuses a provider the caller does not own', async () => {
      (repo.findById as vi.Mock).mockResolvedValue([{ ...mockProvider, userId: 2, isShared: true }]);
      await expect(service.setDefault(10, mockUser)).rejects.toThrow(ForbiddenException);
      expect(preferences.setDefaults).not.toHaveBeenCalled();
    });
  });

  describe('getProviderWithDecryptedPassword', () => {
    it('should return provider with plain password', async () => {
      const result = await service.getProviderWithDecryptedPassword(10, mockUser);
      expect(result.plainPassword).toBe('decrypted');
    });
  });

  describe('getSharedDefaultWithDecryptedPassword', () => {
    it('returns the shared default with its decrypted password', async () => {
      (repo.findSharedDefault as vi.Mock).mockResolvedValue([{ ...mockProvider, id: 22, userId: 9, isShared: true, isDefault: true }]);

      const result = await service.getSharedDefaultWithDecryptedPassword();

      expect(repo.findSharedDefault).toHaveBeenCalledOnce();
      expect(encryption.decrypt).toHaveBeenCalledWith('encrypted');
      expect(result).toMatchObject({ id: 22, plainPassword: 'decrypted' });
    });

    it('returns null without decrypting when no shared default exists', async () => {
      const result = await service.getSharedDefaultWithDecryptedPassword();

      expect(result).toBeNull();
      expect(encryption.decrypt).not.toHaveBeenCalled();
    });

    it('preserves a missing password as null', async () => {
      (repo.findSharedDefault as vi.Mock).mockResolvedValue([{ ...mockProvider, passwordEnc: null, isShared: true, isDefault: true }]);

      const result = await service.getSharedDefaultWithDecryptedPassword();

      expect(result?.plainPassword).toBeNull();
      expect(encryption.decrypt).not.toHaveBeenCalled();
    });
  });

  describe('toggleShared', () => {
    it('allows a superuser to toggle sharing', async () => {
      const result = await service.toggleShared(10, mockAdmin);
      expect(result.isShared).toBe(true);
      expect(repo.setSharedByOwner).toHaveBeenCalledWith(10, mockAdmin.id, true);
    });

    it('allows a manage_email user to toggle sharing on an owned provider', async () => {
      const result = await service.toggleShared(10, mockEmailManager);

      expect(result.isShared).toBe(true);
      expect(repo.setSharedByOwner).toHaveBeenCalledWith(10, mockEmailManager.id, true);
    });

    it('rejects a caller without manage_email before looking up the provider', async () => {
      await expect(service.toggleShared(10, mockUser)).rejects.toThrow(ForbiddenException);
      expect(repo.findById).not.toHaveBeenCalled();
      expect(repo.setSharedByOwner).not.toHaveBeenCalled();
    });

    it('does not let manage_email bypass provider ownership', async () => {
      (repo.findById as vi.Mock).mockResolvedValue([{ ...mockProvider, userId: 99 }]);

      await expect(service.toggleShared(10, mockEmailManager)).rejects.toThrow(ForbiddenException);
      expect(repo.setSharedByOwner).not.toHaveBeenCalled();
    });
  });

  describe('system provider authorization', () => {
    it('keeps setting the system provider restricted to superusers', async () => {
      await expect(service.setSystemProvider(10, mockEmailManager)).rejects.toThrow(ForbiddenException);
      expect(repo.findById).not.toHaveBeenCalled();
      expect(repo.setSystemProvider).not.toHaveBeenCalled();
    });

    it('keeps clearing the system provider restricted to superusers', async () => {
      await expect(service.clearSystemProvider(mockEmailManager)).rejects.toThrow(ForbiddenException);
      expect(repo.clearSystemProvider).not.toHaveBeenCalled();
    });
  });

  describe('testConnection', () => {
    it('returns tested: true on a successful probe', async () => {
      const result = await service.testConnection(10, mockUser);
      expect(result).toEqual({ success: true, tested: true });
    });

    it('returns tested: true and the error when the provider rejects the credentials', async () => {
      mailTransport.verify.mockRejectedValue(new MailTransportError('invalid api key', { retryable: false, statusCode: 401 }));
      const result = await service.testConnection(10, mockUser);
      expect(result).toMatchObject({ success: false, tested: true, error: 'invalid api key' });
      expect(repo.recordTestResult).toHaveBeenLastCalledWith(10, false, 'invalid api key');
    });

    it('returns tested: false when the provider cannot be reached', async () => {
      mailTransport.verify.mockRejectedValue(new MailTransportError('fetch failed', { retryable: true }));
      const result = await service.testConnection(10, mockUser);
      expect(result).toMatchObject({ success: false, tested: false, error: 'fetch failed' });
      expect(repo.recordTestResult).toHaveBeenLastCalledWith(10, null, 'fetch failed');
    });

    it('returns tested: false when the provider has no probe', async () => {
      mailTransport.verify.mockRejectedValue(new MailTransportProbeUnavailableError('no probe'));
      const result = await service.testConnection(10, mockUser);
      expect(result).toMatchObject({ success: false, tested: false, error: 'no probe' });
      expect(repo.recordTestResult).toHaveBeenLastCalledWith(10, null, 'no probe');
    });

    it('keeps the outcome on the provider so the page can show it later', async () => {
      await service.testConnection(10, mockUser);
      expect(repo.recordTestResult).toHaveBeenLastCalledWith(10, true, null);

      mailTransport.verify.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:1025'));
      await service.testConnection(10, mockUser);
      expect(repo.recordTestResult).toHaveBeenLastCalledWith(10, false, 'connect ECONNREFUSED 127.0.0.1:1025');
    });

    it('builds the transport from the stored provider row', async () => {
      (repo.findById as vi.Mock).mockResolvedValue([{ ...mockProvider, providerType: 'resend', tlsRejectUnauthorized: false }]);
      await service.testConnection(10, mockUser);
      expect(transport.createTransport).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'resend', tlsRejectUnauthorized: false, password: 'decrypted' }),
      );
      expect(transport.buildTransporter).not.toHaveBeenCalled();
    });
  });

  describe('provider kinds', () => {
    it('still requires a host for smtp', async () => {
      await expect(service.create({ name: 'x', host: '', port: 587 }, mockUser)).rejects.toThrow(BadRequestException);
    });

    it('fills the api row defaults from the catalog', async () => {
      await service.create({ name: 'R', providerType: 'resend', password: 're_test', fromAddress: 'books@x.dev' }, mockUser);
      expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({ providerType: 'resend', host: '', port: 587, auth: true, startTls: true }));
    });

    it('requires a secret for an api kind', async () => {
      await expect(service.create({ name: 'R', providerType: 'resend', fromAddress: 'books@x.dev' }, mockUser)).rejects.toThrow(BadRequestException);
    });

    it('requires a sender address for an api kind', async () => {
      await expect(service.create({ name: 'R', providerType: 'resend', password: 're_test' }, mockUser)).rejects.toThrow(BadRequestException);
    });

    it('requires a sending domain for mailgun and a region for ses', async () => {
      await expect(service.create({ name: 'M', providerType: 'mailgun', password: 'k', fromAddress: 'b@x.dev' }, mockUser)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.create({ name: 'S', providerType: 'ses', password: 'k', fromAddress: 'b@x.dev' }, mockUser)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('clears the old secret and connection fields when the service changes', async () => {
      await service.update(10, { providerType: 'brevo' }, mockUser);
      expect(repo.update).toHaveBeenCalledWith(
        10,
        1,
        expect.objectContaining({ providerType: 'brevo', passwordEnc: null, username: null, apiDomain: null, apiRegion: null }),
      );
    });
  });

  describe('getOwnedOrShared', () => {
    it('should throw ForbiddenException if not owner and not shared', async () => {
      const otherUser: RequestUser = { ...mockUser, id: 99, contentFilters: EMPTY_CONTENT_FILTER_RULES };
      (repo.findById as vi.Mock).mockResolvedValue([{ ...mockProvider, userId: 1, isShared: false }]);
      await expect(service.findOne(10, otherUser)).rejects.toThrow(ForbiddenException);
    });

    it('should allow access if not owner but shared', async () => {
      const otherUser: RequestUser = { ...mockUser, id: 99, contentFilters: EMPTY_CONTENT_FILTER_RULES };
      (repo.findById as vi.Mock).mockResolvedValue([{ ...mockProvider, userId: 1, isShared: true }]);
      const result = await service.findOne(10, otherUser);
      expect(result.id).toBe(10);
    });
  });
});
