import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { AiProvider, AiStudioStyle, LogoPosition } from '@prisma/client';
import { StorageEncryptionUtil } from '../../../core/modules/media/utils/storage-encryption.util.js';
import { SettingsService } from './settings.service.js';

describe('SettingsService', () => {
  let service: SettingsService;
  let prismaMock: {
    storeSettings: {
      findUnique: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };

  const mockConfig = {
    encryptionKey: 'unit-test-encryption-secret-32-chars',
    storageEncryptionKey: 'unit-test-storage-secret-32-chars!!',
  } as any;

  beforeEach(() => {
    prismaMock = {
      storeSettings: {
        findUnique: vi.fn(),
        upsert: vi.fn(),
        update: vi.fn(),
      },
    };
    service = new SettingsService(prismaMock as any, mockConfig);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns default unconfigured masked settings when no row exists', async () => {
    prismaMock.storeSettings.findUnique.mockResolvedValue(null);

    const result = await service.getAiSettings();

    expect(result).toEqual({
      aiProvider: AiProvider.NONE,
      hasAiApiKey: false,
      aiApiKeyLast4: null,
      aiApiKeyMasked: null,
      aiDefaultStyle: AiStudioStyle.CLEAN_STUDIO_WHITE,
      autoBrandLogoOverlay: true,
      logoPosition: LogoPosition.BOTTOM_RIGHT,
      storeLogoUrl: null,
      updatedAt: null,
    });
  });

  it('encrypts aiApiKey on update and returns only masked last 4 chars', async () => {
    const rawKey = 'sk-proj-supersecretkey7890';
    prismaMock.storeSettings.findUnique.mockResolvedValue(null);
    prismaMock.storeSettings.upsert.mockImplementation(async ({ create }) => ({
      ...create,
      updatedAt: new Date('2026-12-13T12:00:00Z'),
    }));

    const result = await service.updateAiSettings({
      aiProvider: AiProvider.OPENAI,
      aiApiKey: rawKey,
      aiDefaultStyle: AiStudioStyle.WARM_MINIMAL_BOUTIQUE,
      autoBrandLogoOverlay: true,
      logoPosition: LogoPosition.TOP_RIGHT,
      storeLogoUrl: 'https://cdn.example.com/logo.png',
    });

    const upsertCall = prismaMock.storeSettings.upsert.mock.calls[0][0];
    expect(upsertCall.create.aiApiKey).toBeTruthy();
    expect(upsertCall.create.aiApiKey).not.toBe(rawKey);
    expect(upsertCall.create.aiApiKey.split(':')).toHaveLength(3);
    expect(upsertCall.create.aiApiKeyLast4).toBe('7890');

    expect(result.hasAiApiKey).toBe(true);
    expect(result.aiApiKeyLast4).toBe('7890');
    expect(result.aiApiKeyMasked).toBe('â€¢â€¢â€¢â€¢7890');
    expect(
      (result as unknown as Record<string, unknown>).aiApiKey,
    ).toBeUndefined();
  });

  it('preserves existing encrypted key when aiApiKey is omitted or empty', async () => {
    prismaMock.storeSettings.findUnique.mockResolvedValue({
      id: 'default',
      aiProvider: AiProvider.GEMINI,
      aiApiKey: 'aa:bb:cc',
      aiApiKeyLast4: '4321',
      aiDefaultStyle: AiStudioStyle.CLEAN_STUDIO_WHITE,
      autoBrandLogoOverlay: true,
      logoPosition: LogoPosition.BOTTOM_RIGHT,
      storeLogoUrl: null,
      updatedAt: new Date(),
    });
    prismaMock.storeSettings.upsert.mockImplementation(async ({ update }) => ({
      id: 'default',
      ...update,
      updatedAt: new Date(),
    }));

    const result = await service.updateAiSettings({
      aiApiKey: '',
      logoPosition: LogoPosition.TOP_LEFT,
    });

    const upsertCall = prismaMock.storeSettings.upsert.mock.calls[0][0];
    expect(upsertCall.update.aiApiKey).toBe('aa:bb:cc');
    expect(upsertCall.update.aiApiKeyLast4).toBe('4321');
    expect(result.hasAiApiKey).toBe(true);
    expect(result.aiApiKeyLast4).toBe('4321');
    expect(result.logoPosition).toBe(LogoPosition.TOP_LEFT);
  });

  it('clears stored key when clearAiApiKey is true', async () => {
    prismaMock.storeSettings.findUnique.mockResolvedValue({
      id: 'default',
      aiProvider: AiProvider.GEMINI,
      aiApiKey: 'aa:bb:cc',
      aiApiKeyLast4: '4321',
      aiDefaultStyle: AiStudioStyle.CLEAN_STUDIO_WHITE,
      autoBrandLogoOverlay: true,
      logoPosition: LogoPosition.BOTTOM_RIGHT,
      storeLogoUrl: null,
      updatedAt: new Date(),
    });
    prismaMock.storeSettings.upsert.mockImplementation(async ({ update }) => ({
      id: 'default',
      ...update,
      updatedAt: new Date(),
    }));

    const result = await service.updateAiSettings({
      clearAiApiKey: true,
    });

    expect(result.hasAiApiKey).toBe(false);
    expect(result.aiApiKeyLast4).toBeNull();
    expect(result.aiApiKeyMasked).toBeNull();
  });

  it('decrypts stored aiApiKey in getResolvedAiSettings', async () => {
    const rawKey = 'AIzaSyTestGeminiKey9988';
    prismaMock.storeSettings.findUnique.mockResolvedValue(null);
    prismaMock.storeSettings.upsert.mockImplementation(async ({ create }) => ({
      ...create,
      updatedAt: new Date(),
    }));
    await service.updateAiSettings({
      aiProvider: AiProvider.GEMINI,
      aiApiKey: rawKey,
    });

    const savedEncrypted =
      prismaMock.storeSettings.upsert.mock.calls[0][0].create.aiApiKey;

    prismaMock.storeSettings.findUnique.mockResolvedValue({
      id: 'default',
      aiProvider: AiProvider.GEMINI,
      aiApiKey: savedEncrypted,
      aiApiKeyLast4: '9988',
      aiDefaultStyle: AiStudioStyle.SOFT_GRAY_EDITORIAL,
      autoBrandLogoOverlay: false,
      logoPosition: LogoPosition.TOP_LEFT,
      storeLogoUrl: null,
      updatedAt: new Date(),
    });

    const resolved = await service.getResolvedAiSettings();
    expect(resolved.aiProvider).toBe(AiProvider.GEMINI);
    expect(resolved.aiApiKey).toBe(rawKey);
    expect(resolved.aiDefaultStyle).toBe(AiStudioStyle.SOFT_GRAY_EDITORIAL);
  });

  it('returns default dead-stock store settings when no row exists', async () => {
    prismaMock.storeSettings.findUnique.mockResolvedValue(null);

    const result = await service.getStoreSettings();
    expect(result).toEqual({
      deadStockAlertDays: 60,
      deadStockAlertEnabled: true,
      lastDeadStockAlertAt: null,
      updatedAt: null,
    });
  });

  it('updates deadStockAlertDays and deadStockAlertEnabled', async () => {
    prismaMock.storeSettings.findUnique.mockResolvedValue({
      deadStockAlertDays: 60,
      deadStockAlertEnabled: true,
    });
    const now = new Date('2026-12-14T00:00:00Z');
    prismaMock.storeSettings.upsert.mockResolvedValue({
      deadStockAlertDays: 90,
      deadStockAlertEnabled: false,
      lastDeadStockAlertAt: null,
      updatedAt: now,
    });

    const result = await service.updateStoreSettings({
      deadStockAlertDays: 90,
      deadStockAlertEnabled: false,
    });

    expect(result).toEqual({
      deadStockAlertDays: 90,
      deadStockAlertEnabled: false,
      lastDeadStockAlertAt: null,
      updatedAt: now,
    });
    expect(prismaMock.storeSettings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: {
          deadStockAlertDays: 90,
          deadStockAlertEnabled: false,
        },
      }),
    );
  });

  describe('BYOS storage settings', () => {
    it('returns SYSTEM_DEFAULT unconfigured when no row exists', async () => {
      prismaMock.storeSettings.findUnique.mockResolvedValue(null);

      const result = await service.getStorageSettings();

      expect(result).toEqual({
        provider: 'SYSTEM_DEFAULT',
        isConfigured: false,
        verifiedAt: null,
        maskedCredentials: {},
      });
    });

    it('encrypts credentials on update and returns masked secrets', async () => {
      prismaMock.storeSettings.findUnique.mockResolvedValue(null);
      prismaMock.storeSettings.upsert.mockImplementation(async ({ create }) => ({
        ...create,
      }));

      const result = await service.updateStorageSettings({
        provider: 'CLOUDINARY',
        credentials: {
          cloudName: 'demo-cloud',
          apiKey: 'key-12345678',
          apiSecret: 'super-secret-9999',
        },
      });

      const upsertCall = prismaMock.storeSettings.upsert.mock.calls[0][0];
      expect(upsertCall.create.storageProvider).toBe('CLOUDINARY');
      expect(upsertCall.create.storageConfigEncrypted).toBeTruthy();
      expect(upsertCall.create.storageConfigEncrypted).not.toContain(
        'super-secret-9999',
      );

      expect(result).toEqual({
        provider: 'CLOUDINARY',
        isConfigured: true,
        verifiedAt: null,
        maskedCredentials: {
          cloudName: 'demo-cloud',
          apiKey: '••••••••5678',
          apiSecret: '••••••••9999',
        },
      });
    });

    it('preserves existing secret values when masked placeholders are submitted', async () => {
      const encrypted = StorageEncryptionUtil.encryptConfig(
        {
          cloudName: 'demo-cloud',
          apiKey: 'original-key-1111',
          apiSecret: 'original-secret-2222',
        },
        mockConfig.storageEncryptionKey,
      );

      prismaMock.storeSettings.findUnique.mockResolvedValue({
        storageProvider: 'CLOUDINARY',
        storageConfigEncrypted: encrypted,
      });
      prismaMock.storeSettings.upsert.mockImplementation(async ({ update }) => ({
        ...update,
      }));

      const result = await service.updateStorageSettings({
        provider: 'CLOUDINARY',
        credentials: {
          cloudName: 'updated-cloud',
          apiKey: '••••••••1111',
          apiSecret: '••••••••2222',
        },
      });

      const upsertCall = prismaMock.storeSettings.upsert.mock.calls[0][0];
      const decrypted = StorageEncryptionUtil.decryptConfig<{
        cloudName: string;
        apiKey: string;
        apiSecret: string;
      }>(
        upsertCall.update.storageConfigEncrypted,
        mockConfig.storageEncryptionKey,
      );

      expect(decrypted).toEqual({
        cloudName: 'updated-cloud',
        apiKey: 'original-key-1111',
        apiSecret: 'original-secret-2222',
      });
      expect(result.maskedCredentials.cloudName).toBe('updated-cloud');
      expect(result.maskedCredentials.apiSecret).toBe('••••••••2222');
    });

    it('validates provider-specific required fields', async () => {
      prismaMock.storeSettings.findUnique.mockResolvedValue(null);

      await expect(
        service.updateStorageSettings({
          provider: 'CLOUDFLARE_R2',
          credentials: {
            endpoint: 'https://acct.r2.cloudflarestorage.com',
            bucket: 'my-bucket',
          },
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('tests ImgBB connection and updates storageVerifiedAt', async () => {
      const encrypted = StorageEncryptionUtil.encryptConfig(
        { imgbbApiKey: 'imgbb-secret-1234' },
        mockConfig.storageEncryptionKey,
      );
      prismaMock.storeSettings.findUnique.mockResolvedValue({
        storageProvider: 'IMGBB',
        storageConfigEncrypted: encrypted,
      });
      prismaMock.storeSettings.update.mockResolvedValue({});

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            id: 'img-1',
            display_url: 'https://i.ibb.co/test/byos-connection-test.png',
          },
        }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const result = await service.testStorageConnection({});

      expect(result.success).toBe(true);
      expect(result.provider).toBe('IMGBB');
      expect(result.sampleUrl).toBe(
        'https://i.ibb.co/test/byos-connection-test.png',
      );
      expect(typeof result.latencyMs).toBe('number');
      expect(prismaMock.storeSettings.update).toHaveBeenCalledTimes(1);
    });

    it('returns 400 BadRequestException when connection test fails', async () => {
      prismaMock.storeSettings.findUnique.mockResolvedValue(null);

      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        json: async () => ({ message: 'Invalid private key' }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        service.testStorageConnection({
          provider: 'IMAGEKIT',
          credentials: {
            urlEndpoint: 'https://ik.imagekit.io/demo',
            publicKey: 'public_123',
            privateKey: 'private_bad',
          },
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
