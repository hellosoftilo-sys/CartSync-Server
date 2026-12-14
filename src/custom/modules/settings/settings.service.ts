import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { appConfig } from '../../../config/app.config.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { createByosStorageProvider } from '../../../core/modules/media/adapters/byos-storage.adapters.js';
import {
  STORAGE_PROVIDER_FIELDS,
  STORAGE_PROVIDER_REQUIRED_FIELDS,
  STORAGE_SENSITIVE_FIELDS,
  type ByosStorageProvider,
  type StorageCredentials,
} from '../../../core/modules/media/interfaces/byos-storage.interface.js';
import { StorageEncryptionUtil } from '../../../core/modules/media/utils/storage-encryption.util.js';
import {
  decryptSecret,
  encryptSecret,
} from '../../../core/modules/notifications/utils/encryption.util.js';
import {
  AiProvider,
  AiStudioStyle,
  LogoPosition,
  type StoreSettings,
} from '@prisma/client';
import type { UpdateAiSettingsDto } from './dto/ai-settings.dto.js';
import type {
  TestStorageSettingsDto,
  UpdateStorageSettingsDto,
} from './dto/storage-settings.dto.js';
import type { UpdateStoreSettingsDto } from './dto/store-settings.dto.js';

export const DEFAULT_STORE_SETTINGS_ID = 'default';

// 1x1 transparent PNG
const TEST_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

export interface StorageSettingsView {
  provider: ByosStorageProvider;
  isConfigured: boolean;
  verifiedAt: Date | null;
  maskedCredentials: Partial<Record<keyof StorageCredentials, string>>;
}

export interface StorageConnectionTestResult {
  success: true;
  provider: ByosStorageProvider;
  sampleUrl: string;
  latencyMs: number;
}

export interface StoreSettingsView {
  deadStockAlertDays: number;
  deadStockAlertEnabled: boolean;
  lastDeadStockAlertAt: Date | null;
  updatedAt: Date | null;
}

export interface MaskedAiSettings {
  aiProvider: AiProvider;
  hasAiApiKey: boolean;
  aiApiKeyLast4: string | null;
  aiApiKeyMasked: string | null;
  aiDefaultStyle: AiStudioStyle;
  autoBrandLogoOverlay: boolean;
  logoPosition: LogoPosition;
  storeLogoUrl: string | null;
  updatedAt: Date | null;
}

export interface ResolvedAiSettings {
  aiProvider: AiProvider;
  aiApiKey: string | null;
  aiDefaultStyle: AiStudioStyle;
  autoBrandLogoOverlay: boolean;
  logoPosition: LogoPosition;
  storeLogoUrl: string | null;
}

@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  private extractLast4(
    row: Pick<StoreSettings, 'aiApiKey' | 'aiApiKeyLast4'>,
  ): string | null {
    if (!row.aiApiKey) {
      return null;
    }

    if (row.aiApiKeyLast4) {
      return row.aiApiKeyLast4;
    }

    try {
      const decrypted = decryptSecret(row.aiApiKey, this.config.encryptionKey);
      return decrypted ? decrypted.slice(-4) : null;
    } catch {
      this.logger.warn(
        'Unable to decrypt stored AI API key to derive last 4 characters',
      );
      return null;
    }
  }

  private toMaskedAiSettings(row: StoreSettings | null): MaskedAiSettings {
    if (!row) {
      return {
        aiProvider: AiProvider.NONE,
        hasAiApiKey: false,
        aiApiKeyLast4: null,
        aiApiKeyMasked: null,
        aiDefaultStyle: AiStudioStyle.CLEAN_STUDIO_WHITE,
        autoBrandLogoOverlay: true,
        logoPosition: LogoPosition.BOTTOM_RIGHT,
        storeLogoUrl: null,
        updatedAt: null,
      };
    }

    const hasAiApiKey = Boolean(row.aiApiKey && row.aiApiKey.length > 0);
    const last4 = hasAiApiKey ? this.extractLast4(row) : null;

    return {
      aiProvider: row.aiProvider,
      hasAiApiKey,
      aiApiKeyLast4: last4,
      aiApiKeyMasked: hasAiApiKey
        ? last4
          ? `â€¢â€¢â€¢â€¢${last4}`
          : 'â€¢â€¢â€¢â€¢â€¢â€¢â€¢â€¢'
        : null,
      aiDefaultStyle: row.aiDefaultStyle,
      autoBrandLogoOverlay: row.autoBrandLogoOverlay,
      logoPosition: row.logoPosition,
      storeLogoUrl: row.storeLogoUrl ?? null,
      updatedAt: row.updatedAt,
    };
  }

  async getStoreSettings(): Promise<StoreSettingsView> {
    const row = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      select: {
        deadStockAlertDays: true,
        deadStockAlertEnabled: true,
        lastDeadStockAlertAt: true,
        updatedAt: true,
      },
    });

    if (!row) {
      return {
        deadStockAlertDays: 60,
        deadStockAlertEnabled: true,
        lastDeadStockAlertAt: null,
        updatedAt: null,
      };
    }

    return row;
  }

  async updateStoreSettings(
    dto: UpdateStoreSettingsDto,
  ): Promise<StoreSettingsView> {
    const existing = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      select: {
        deadStockAlertDays: true,
        deadStockAlertEnabled: true,
      },
    });

    const deadStockAlertDays =
      dto.deadStockAlertDays ?? existing?.deadStockAlertDays ?? 60;
    const deadStockAlertEnabled =
      dto.deadStockAlertEnabled ?? existing?.deadStockAlertEnabled ?? true;

    const saved = await this.prisma.storeSettings.upsert({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      create: {
        id: DEFAULT_STORE_SETTINGS_ID,
        deadStockAlertDays,
        deadStockAlertEnabled,
      },
      update: {
        deadStockAlertDays,
        deadStockAlertEnabled,
      },
      select: {
        deadStockAlertDays: true,
        deadStockAlertEnabled: true,
        lastDeadStockAlertAt: true,
        updatedAt: true,
      },
    });

    return saved;
  }

  async getAiSettings(): Promise<MaskedAiSettings> {
    const row = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
    });

    return this.toMaskedAiSettings(row);
  }

  async updateAiSettings(dto: UpdateAiSettingsDto): Promise<MaskedAiSettings> {
    const existing = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
    });

    let encryptedApiKey = existing?.aiApiKey ?? null;
    let apiKeyLast4 = existing?.aiApiKeyLast4 ?? null;

    if (dto.clearAiApiKey === true || dto.aiApiKey === null) {
      encryptedApiKey = null;
      apiKeyLast4 = null;
    } else if (
      typeof dto.aiApiKey === 'string' &&
      dto.aiApiKey.trim().length > 0
    ) {
      const trimmedKey = dto.aiApiKey.trim();
      encryptedApiKey = encryptSecret(trimmedKey, this.config.encryptionKey);
      apiKeyLast4 = trimmedKey.slice(-4);
    }

    const aiProvider =
      dto.aiProvider ?? existing?.aiProvider ?? AiProvider.NONE;
    const aiDefaultStyle =
      dto.aiDefaultStyle ??
      existing?.aiDefaultStyle ??
      AiStudioStyle.CLEAN_STUDIO_WHITE;
    const autoBrandLogoOverlay =
      dto.autoBrandLogoOverlay ?? existing?.autoBrandLogoOverlay ?? true;
    const logoPosition =
      dto.logoPosition ?? existing?.logoPosition ?? LogoPosition.BOTTOM_RIGHT;
    const storeLogoUrl =
      dto.storeLogoUrl !== undefined
        ? dto.storeLogoUrl?.trim() || null
        : (existing?.storeLogoUrl ?? null);

    const saved = await this.prisma.storeSettings.upsert({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      create: {
        id: DEFAULT_STORE_SETTINGS_ID,
        aiProvider,
        aiApiKey: encryptedApiKey,
        aiApiKeyLast4: apiKeyLast4,
        aiDefaultStyle,
        autoBrandLogoOverlay,
        logoPosition,
        storeLogoUrl,
      },
      update: {
        aiProvider,
        aiApiKey: encryptedApiKey,
        aiApiKeyLast4: apiKeyLast4,
        aiDefaultStyle,
        autoBrandLogoOverlay,
        logoPosition,
        storeLogoUrl,
      },
    });

    return this.toMaskedAiSettings(saved);
  }

  async getResolvedAiSettings(): Promise<ResolvedAiSettings> {
    const row = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
    });

    if (!row) {
      return {
        aiProvider: AiProvider.NONE,
        aiApiKey: null,
        aiDefaultStyle: AiStudioStyle.CLEAN_STUDIO_WHITE,
        autoBrandLogoOverlay: true,
        logoPosition: LogoPosition.BOTTOM_RIGHT,
        storeLogoUrl: null,
      };
    }

    let decryptedKey: string | null = null;
    if (row.aiApiKey) {
      decryptedKey =
        decryptSecret(row.aiApiKey, this.config.encryptionKey) || null;
    }

    return {
      aiProvider: row.aiProvider,
      aiApiKey: decryptedKey,
      aiDefaultStyle: row.aiDefaultStyle,
      autoBrandLogoOverlay: row.autoBrandLogoOverlay,
      logoPosition: row.logoPosition,
      storeLogoUrl: row.storeLogoUrl ?? null,
    };
  }

  private getStorageEncryptionKey(): string {
    return this.config.storageEncryptionKey || this.config.encryptionKey;
  }

  private decryptStoredCredentials(
    encrypted: string | null | undefined,
  ): StorageCredentials {
    if (!encrypted) {
      return {};
    }

    try {
      return StorageEncryptionUtil.decryptConfig<StorageCredentials>(
        encrypted,
        this.getStorageEncryptionKey(),
      );
    } catch {
      this.logger.warn('Unable to decrypt stored BYOS storage credentials');
      return {};
    }
  }

  private maskStorageCredentials(
    provider: ByosStorageProvider,
    credentials: StorageCredentials,
  ): Partial<Record<keyof StorageCredentials, string>> {
    if (provider === 'SYSTEM_DEFAULT') {
      return {};
    }

    const masked: Partial<Record<keyof StorageCredentials, string>> = {};
    const fields = STORAGE_PROVIDER_FIELDS[provider] ?? [];

    for (const field of fields) {
      const val = credentials[field];
      if (!val) continue;

      if (STORAGE_SENSITIVE_FIELDS.includes(field)) {
        const last4 = val.slice(-4);
        masked[field] = last4 ? `••••••••${last4}` : '••••••••';
      } else {
        masked[field] = val;
      }
    }

    return masked;
  }

  private extractIncomingCredentials(
    dto: UpdateStorageSettingsDto | TestStorageSettingsDto,
  ): StorageCredentials {
    return {
      cloudName: dto.credentials?.cloudName ?? dto.cloudName,
      apiKey: dto.credentials?.apiKey ?? dto.apiKey,
      apiSecret: dto.credentials?.apiSecret ?? dto.apiSecret,
      urlEndpoint: dto.credentials?.urlEndpoint ?? dto.urlEndpoint,
      publicKey: dto.credentials?.publicKey ?? dto.publicKey,
      privateKey: dto.credentials?.privateKey ?? dto.privateKey,
      endpoint: dto.credentials?.endpoint ?? dto.endpoint,
      bucket: dto.credentials?.bucket ?? dto.bucket,
      accessKeyId: dto.credentials?.accessKeyId ?? dto.accessKeyId,
      secretAccessKey: dto.credentials?.secretAccessKey ?? dto.secretAccessKey,
      publicBaseUrl: dto.credentials?.publicBaseUrl ?? dto.publicBaseUrl,
      imgbbApiKey: dto.credentials?.imgbbApiKey ?? dto.imgbbApiKey,
    };
  }

  private mergeAndValidateCredentials(
    provider: ByosStorageProvider,
    incoming: StorageCredentials,
    existing: StorageCredentials,
  ): StorageCredentials {
    if (provider === 'SYSTEM_DEFAULT') {
      return {};
    }

    const merged: StorageCredentials = {};
    const fields = STORAGE_PROVIDER_FIELDS[provider] ?? [];

    for (const field of fields) {
      const raw = incoming[field];
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.startsWith('••••')) {
          if (existing[field]) {
            merged[field] = existing[field];
          }
        } else if (trimmed.length > 0) {
          merged[field] = trimmed;
        }
      } else if (raw === undefined && existing[field]) {
        merged[field] = existing[field];
      }
    }

    const required = STORAGE_PROVIDER_REQUIRED_FIELDS[provider] ?? [];
    const missing = required.filter((field) => !merged[field]);
    if (missing.length > 0) {
      throw new BadRequestException(
        `Missing required ${provider} field(s): ${missing.join(', ')}`,
      );
    }

    return merged;
  }

  async getStorageSettings(): Promise<StorageSettingsView> {
    const row = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      select: {
        storageProvider: true,
        storageConfigEncrypted: true,
        storageVerifiedAt: true,
      },
    });

    const provider =
      (row?.storageProvider as ByosStorageProvider | undefined) ??
      'SYSTEM_DEFAULT';
    const credentials = this.decryptStoredCredentials(
      row?.storageConfigEncrypted,
    );

    return {
      provider,
      isConfigured:
        provider !== 'SYSTEM_DEFAULT' && Boolean(row?.storageConfigEncrypted),
      verifiedAt: row?.storageVerifiedAt ?? null,
      maskedCredentials: this.maskStorageCredentials(provider, credentials),
    };
  }

  async updateStorageSettings(
    dto: UpdateStorageSettingsDto,
  ): Promise<StorageSettingsView> {
    const existing = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      select: {
        storageProvider: true,
        storageConfigEncrypted: true,
      },
    });

    const existingCredentials = this.decryptStoredCredentials(
      existing?.storageConfigEncrypted,
    );
    const incoming = this.extractIncomingCredentials(dto);
    const merged = this.mergeAndValidateCredentials(
      dto.provider,
      incoming,
      existingCredentials,
    );

    const encrypted =
      dto.provider === 'SYSTEM_DEFAULT'
        ? null
        : StorageEncryptionUtil.encryptConfig(
            merged as Record<string, unknown>,
            this.getStorageEncryptionKey(),
          );

    const saved = await this.prisma.storeSettings.upsert({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      create: {
        id: DEFAULT_STORE_SETTINGS_ID,
        storageProvider: dto.provider,
        storageConfigEncrypted: encrypted,
        storageVerifiedAt: null,
      },
      update: {
        storageProvider: dto.provider,
        storageConfigEncrypted: encrypted,
        storageVerifiedAt: null,
      },
      select: {
        storageProvider: true,
        storageConfigEncrypted: true,
        storageVerifiedAt: true,
      },
    });

    const provider = saved.storageProvider as ByosStorageProvider;
    return {
      provider,
      isConfigured:
        provider !== 'SYSTEM_DEFAULT' && Boolean(saved.storageConfigEncrypted),
      verifiedAt: saved.storageVerifiedAt ?? null,
      maskedCredentials: this.maskStorageCredentials(provider, merged),
    };
  }

  async testStorageConnection(
    dto: TestStorageSettingsDto,
  ): Promise<StorageConnectionTestResult> {
    const existing = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      select: {
        storageProvider: true,
        storageConfigEncrypted: true,
      },
    });

    const provider =
      dto.provider ??
      (existing?.storageProvider as ByosStorageProvider | undefined) ??
      'SYSTEM_DEFAULT';

    if (provider === 'SYSTEM_DEFAULT') {
      throw new BadRequestException(
        'Select a custom storage provider (CLOUDINARY, IMAGEKIT, CLOUDFLARE_R2, or IMGBB) to test connection',
      );
    }

    const existingCredentials = this.decryptStoredCredentials(
      existing?.storageConfigEncrypted,
    );
    const incoming = this.extractIncomingCredentials(dto);
    const credentials = this.mergeAndValidateCredentials(
      provider,
      incoming,
      existingCredentials,
    );

    const adapter = createByosStorageProvider(provider, credentials);
    if (!adapter) {
      throw new BadRequestException(
        `Unsupported storage provider for testing: ${provider}`,
      );
    }

    const start = Date.now();
    try {
      const result = await adapter.upload({
        buffer: TEST_PNG_BUFFER,
        originalName: 'byos-connection-test.png',
        mimeType: 'image/png',
        size: TEST_PNG_BUFFER.length,
        folder: 'connection-test',
      });
      const latencyMs = Date.now() - start;

      await adapter.delete(result.key).catch(() => undefined);

      if (existing?.storageProvider === provider) {
        await this.prisma.storeSettings
          .update({
            where: { id: DEFAULT_STORE_SETTINGS_ID },
            data: { storageVerifiedAt: new Date() },
          })
          .catch(() => undefined);
      }

      return {
        success: true,
        provider,
        sampleUrl: result.url,
        latencyMs,
      };
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new BadRequestException(
        `Storage connection test failed for ${provider}: ${message}`,
      );
    }
  }
}
