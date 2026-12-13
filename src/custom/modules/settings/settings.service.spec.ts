import { describe, expect, it, vi, beforeEach } from 'vitest';
import { AiProvider, AiStudioStyle, LogoPosition } from '@prisma/client';
import { SettingsService } from './settings.service.js';

describe('SettingsService', () => {
  let service: SettingsService;
  let prismaMock: {
    storeSettings: {
      findUnique: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
    };
  };

  const mockConfig = {
    encryptionKey: 'unit-test-encryption-secret-32-chars',
  } as any;

  beforeEach(() => {
    prismaMock = {
      storeSettings: {
        findUnique: vi.fn(),
        upsert: vi.fn(),
      },
    };
    service = new SettingsService(prismaMock as any, mockConfig);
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
});
