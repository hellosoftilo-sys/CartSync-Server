import { BadRequestException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../../../config/app.config.js';
import { MediaService } from '../media.service.js';
import { StorageEncryptionUtil } from '../utils/storage-encryption.util.js';
import {
  DynamicCloudinaryAdapter,
  DynamicImageKitAdapter,
  DynamicImgBBAdapter,
  createByosStorageProvider,
} from './byos-storage.adapters.js';
import { CloudinaryStorageAdapter } from './cloudinary-storage.adapter.js';
import { LocalStorageAdapter } from './local-storage.adapter.js';
import { S3StorageAdapter } from './s3-storage.adapter.js';

describe('BYOS Storage Adapters & MediaService resolution', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const sampleInput = {
    buffer: Buffer.from('fake-png-bytes'),
    originalName: 'product.png',
    mimeType: 'image/png',
    size: 14,
    folder: 'products',
  };

  it('DynamicCloudinaryAdapter signs upload and returns secure_url', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/product.png',
        public_id: 'products/123-product',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new DynamicCloudinaryAdapter({
      cloudName: 'demo',
      apiKey: 'key123',
      apiSecret: 'sec456',
    });

    const result = await adapter.upload(sampleInput);
    expect(result.url).toBe(
      'https://res.cloudinary.com/demo/image/upload/v1/product.png',
    );
    expect(result.provider).toBe('cloudinary');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.cloudinary.com/v1_1/demo/image/upload',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('DynamicImageKitAdapter sends Basic auth and returns url', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        url: 'https://ik.imagekit.io/demo/products/product.png',
        fileId: 'ik-file-1',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new DynamicImageKitAdapter({
      urlEndpoint: 'https://ik.imagekit.io/demo',
      publicKey: 'pub_123',
      privateKey: 'priv_abc',
    });

    const result = await adapter.upload(sampleInput);
    expect(result.url).toBe('https://ik.imagekit.io/demo/products/product.png');
    expect(result.provider).toBe('imagekit');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const expectedAuth = `Basic ${Buffer.from('priv_abc:').toString('base64')}`;
    expect((init.headers as Record<string, string>).Authorization).toBe(
      expectedAuth,
    );
  });

  it('DynamicImgBBAdapter uploads base64 image and returns display_url', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          id: 'imgbb-1',
          display_url: 'https://i.ibb.co/abc/product.png',
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const adapter = new DynamicImgBBAdapter({ imgbbApiKey: 'imgbb-key-1' });
    const result = await adapter.upload(sampleInput);

    expect(result.url).toBe('https://i.ibb.co/abc/product.png');
    expect(result.provider).toBe('imgbb');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.imgbb.com/1/upload?key=imgbb-key-1',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('throws BadRequestException on provider API failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        json: async () => ({ error: { message: 'Invalid API key' } }),
      }),
    );

    const adapter = new DynamicImgBBAdapter({ imgbbApiKey: 'bad' });
    await expect(adapter.upload(sampleInput)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('creates Cloudflare R2 adapter and returns null for SYSTEM_DEFAULT', () => {
    expect(createByosStorageProvider('SYSTEM_DEFAULT', {})).toBeNull();
    const r2 = createByosStorageProvider('CLOUDFLARE_R2', {
      endpoint: 'https://acct.r2.cloudflarestorage.com',
      bucket: 'store-media',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      publicBaseUrl: 'https://cdn.example.com',
    });
    expect(r2?.providerName).toBe('cloudflare_r2');
  });

  it('MediaService resolves BYOS provider from StoreSettings and falls back to SYSTEM_DEFAULT', async () => {
    const storageKey = 'test-storage-encryption-key-32-chars!!';
    const config = {
      appName: 'CartSync',
      encryptionKey: storageKey,
      storageEncryptionKey: storageKey,
      storage: {
        provider: 'local',
        maxFileSizeMb: 5,
        maxFileSizeBytes: 5 * 1024 * 1024,
        local: { uploadDir: 'uploads', appUrl: 'http://localhost:3000' },
        cloudinary: { cloudName: '', apiKey: '', apiSecret: '' },
        s3: { bucket: '', region: '', accessKeyId: '', secretAccessKey: '' },
      },
    } as unknown as AppConfig;

    const encrypted = StorageEncryptionUtil.encryptConfig(
      { imgbbApiKey: 'tenant-imgbb-key' },
      storageKey,
    );

    const prismaMock = {
      storeSettings: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            storageProvider: 'IMGBB',
            storageConfigEncrypted: encrypted,
          })
          .mockResolvedValueOnce({
            storageProvider: 'SYSTEM_DEFAULT',
            storageConfigEncrypted: null,
          }),
      },
    };

    const mediaService = new MediaService(
      config,
      new LocalStorageAdapter(config),
      new CloudinaryStorageAdapter(config),
      new S3StorageAdapter(config),
      prismaMock as any,
    );

    const byosProvider = await mediaService.resolveActiveProvider();
    expect(byosProvider.providerName).toBe('imgbb');

    const fallbackProvider = await mediaService.resolveActiveProvider();
    expect(fallbackProvider.providerName).toBe('local');
  });
});
