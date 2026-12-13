import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { appConfig } from '../../../config/app.config.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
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
import type { UpdateStoreSettingsDto } from './dto/store-settings.dto.js';

export const DEFAULT_STORE_SETTINGS_ID = 'default';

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
}
