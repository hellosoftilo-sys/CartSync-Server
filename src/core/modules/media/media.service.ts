import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  appConfig,
  type StorageProviderType,
} from '../../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { createByosStorageProvider } from './adapters/byos-storage.adapters.js';
import { CloudinaryStorageAdapter } from './adapters/cloudinary-storage.adapter.js';
import { LocalStorageAdapter } from './adapters/local-storage.adapter.js';
import { S3StorageAdapter } from './adapters/s3-storage.adapter.js';
import type {
  ByosStorageProvider,
  StorageCredentials,
} from './interfaces/byos-storage.interface.js';
import type {
  StorageProvider,
  UploadedMediaFile,
  UploadResult,
} from './interfaces/storage-provider.interface.js';
import { sanitizeFolder } from './media.utils.js';
import { StorageEncryptionUtil } from './utils/storage-encryption.util.js';

export const DEFAULT_ALLOWED_MIME_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

export interface UploadMediaOptions {
  folder?: string;
  allowedMimeTypes?: readonly string[];
  maxSizeBytes?: number;
}

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);
  private readonly providers: Record<StorageProviderType, StorageProvider>;

  constructor(
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
    private readonly localAdapter: LocalStorageAdapter,
    private readonly cloudinaryAdapter: CloudinaryStorageAdapter,
    private readonly s3Adapter: S3StorageAdapter,
    @Optional()
    private readonly prisma?: PrismaService,
  ) {
    this.providers = {
      local: this.localAdapter,
      cloudinary: this.cloudinaryAdapter,
      s3: this.s3Adapter,
    };
  }

  getActiveProvider(): StorageProvider {
    const provider = this.providers[this.config.storage.provider];
    if (!provider) {
      throw new BadRequestException(
        `Unsupported storage provider: ${String(this.config.storage.provider)}`,
      );
    }
    return provider;
  }

  async resolveActiveProvider(): Promise<StorageProvider> {
    if (!this.prisma) {
      return this.getActiveProvider();
    }

    try {
      const settings = await this.prisma.storeSettings.findUnique({
        where: { id: 'default' },
        select: {
          storageProvider: true,
          storageConfigEncrypted: true,
        },
      });

      if (
        settings &&
        settings.storageProvider &&
        settings.storageProvider !== 'SYSTEM_DEFAULT' &&
        settings.storageConfigEncrypted
      ) {
        const credentials =
          StorageEncryptionUtil.decryptConfig<StorageCredentials>(
            settings.storageConfigEncrypted,
            this.config.storageEncryptionKey || this.config.encryptionKey,
          );
        const byosProvider = createByosStorageProvider(
          settings.storageProvider as ByosStorageProvider,
          credentials,
        );
        if (byosProvider) {
          return byosProvider;
        }
      }
    } catch (error) {
      this.logger.warn(
        `Failed to resolve store BYOS storage provider, falling back to system default: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    return this.getActiveProvider();
  }

  private validateFile(
    file: UploadedMediaFile | undefined,
    options?: UploadMediaOptions,
  ): asserts file is UploadedMediaFile {
    if (!file || !file.buffer) {
      throw new BadRequestException('File is required');
    }

    const maxSizeBytes =
      options?.maxSizeBytes ?? this.config.storage.maxFileSizeBytes;

    if (file.size > maxSizeBytes) {
      const maxMb = Number((maxSizeBytes / (1024 * 1024)).toFixed(2));
      throw new PayloadTooLargeException(
        `File "${file.originalname}" exceeds the maximum allowed size of ${maxMb} MB`,
      );
    }

    const allowedMimeTypes =
      options?.allowedMimeTypes ?? DEFAULT_ALLOWED_MIME_TYPES;

    if (!allowedMimeTypes.includes(file.mimetype)) {
      throw new BadRequestException(
        `Unsupported file type "${file.mimetype}". Allowed types: ${allowedMimeTypes.join(', ')}`,
      );
    }
  }

  async upload(
    file: UploadedMediaFile | undefined,
    options?: UploadMediaOptions,
  ): Promise<UploadResult> {
    this.validateFile(file, options);

    const folder = sanitizeFolder(options?.folder);
    const provider = await this.resolveActiveProvider();
    return provider.upload({
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
      folder,
    });
  }

  async uploadMany(
    files: UploadedMediaFile[] | undefined,
    options?: UploadMediaOptions,
  ): Promise<UploadResult[]> {
    if (!files || files.length === 0) {
      throw new BadRequestException('At least one file is required');
    }

    for (const file of files) {
      this.validateFile(file, options);
    }

    const folder = sanitizeFolder(options?.folder);
    const provider = await this.resolveActiveProvider();
    return Promise.all(
      files.map((file) =>
        provider.upload({
          buffer: file.buffer,
          originalName: file.originalname,
          mimeType: file.mimetype,
          size: file.size,
          folder,
        }),
      ),
    );
  }

  async delete(key: string): Promise<void> {
    const trimmedKey = key?.trim();
    if (!trimmedKey) {
      throw new BadRequestException('Storage key is required');
    }

    const provider = await this.resolveActiveProvider();
    await provider.delete(trimmedKey);
  }
}
