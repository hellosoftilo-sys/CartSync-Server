import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type {
  ByosStorageProvider,
  StorageCredentials,
} from '../interfaces/byos-storage.interface.js';
import type {
  StorageProvider,
  UploadFileInput,
  UploadResult,
} from '../interfaces/storage-provider.interface.js';
import { buildSafeFilename, sanitizeFolder } from '../media.utils.js';

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

async function parseJsonSafely(
  response: Response,
): Promise<Record<string, unknown>> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export class DynamicCloudinaryAdapter implements StorageProvider {
  readonly providerName = 'cloudinary' as const;

  constructor(private readonly credentials: StorageCredentials) {}

  private getRequiredCredentials() {
    const { cloudName, apiKey, apiSecret } = this.credentials;
    if (!cloudName || !apiKey || !apiSecret) {
      throw new BadRequestException(
        'Cloudinary credentials (cloudName, apiKey, apiSecret) are incomplete',
      );
    }
    return { cloudName, apiKey, apiSecret };
  }

  private signParams(
    params: Record<string, string>,
    apiSecret: string,
  ): string {
    const serialized = Object.keys(params)
      .sort()
      .map((key) => `${key}=${params[key]}`)
      .join('&');
    return createHash('sha1')
      .update(`${serialized}${apiSecret}`)
      .digest('hex');
  }

  async upload(file: UploadFileInput): Promise<UploadResult> {
    const { cloudName, apiKey, apiSecret } = this.getRequiredCredentials();
    const folder = sanitizeFolder(file.folder);
    const { fileName, stem } = buildSafeFilename(
      file.originalName,
      file.mimeType,
    );
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = this.signParams(
      { folder, public_id: stem, timestamp },
      apiSecret,
    );

    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(file.buffer)], { type: file.mimeType }),
      fileName,
    );
    form.append('api_key', apiKey);
    form.append('timestamp', timestamp);
    form.append('signature', signature);
    form.append('folder', folder);
    form.append('public_id', stem);

    const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`;
    const response = await fetch(endpoint, { method: 'POST', body: form });
    const data = await parseJsonSafely(response);

    if (!response.ok || typeof data.secure_url !== 'string') {
      const errObj = data.error as { message?: string } | undefined;
      const message =
        errObj?.message ??
        `Cloudinary returned HTTP ${response.status} ${response.statusText}`;
      throw new BadRequestException(`Cloudinary upload failed: ${message}`);
    }

    return {
      url: data.secure_url,
      key: typeof data.public_id === 'string' ? data.public_id : stem,
      provider: this.providerName,
      originalName: file.originalName,
      mimeType: file.mimeType,
      size: file.size,
      folder,
    };
  }

  async delete(key: string): Promise<void> {
    const { cloudName, apiKey, apiSecret } = this.getRequiredCredentials();
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = this.signParams(
      { public_id: key, timestamp },
      apiSecret,
    );

    const form = new FormData();
    form.append('public_id', key);
    form.append('api_key', apiKey);
    form.append('timestamp', timestamp);
    form.append('signature', signature);

    const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/destroy`;
    await fetch(endpoint, { method: 'POST', body: form }).catch(() => undefined);
  }
}

export class DynamicImageKitAdapter implements StorageProvider {
  readonly providerName = 'imagekit' as const;

  constructor(private readonly credentials: StorageCredentials) {}

  private getAuthHeader(): string {
    const { privateKey } = this.credentials;
    if (!privateKey) {
      throw new BadRequestException(
        'ImageKit privateKey is required for uploads',
      );
    }
    return `Basic ${Buffer.from(`${privateKey}:`).toString('base64')}`;
  }

  async upload(file: UploadFileInput): Promise<UploadResult> {
    const authHeader = this.getAuthHeader();
    const folder = sanitizeFolder(file.folder);
    const { fileName } = buildSafeFilename(file.originalName, file.mimeType);

    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(file.buffer)], { type: file.mimeType }),
      fileName,
    );
    form.append('fileName', fileName);
    form.append('folder', `/${folder}`);

    const response = await fetch(
      'https://upload.imagekit.io/api/v1/files/upload',
      {
        method: 'POST',
        headers: { Authorization: authHeader },
        body: form,
      },
    );
    const data = await parseJsonSafely(response);

    if (!response.ok || typeof data.url !== 'string') {
      const message =
        typeof data.message === 'string'
          ? data.message
          : `ImageKit returned HTTP ${response.status} ${response.statusText}`;
      throw new BadRequestException(`ImageKit upload failed: ${message}`);
    }

    return {
      url: data.url,
      key:
        typeof data.fileId === 'string'
          ? data.fileId
          : typeof data.filePath === 'string'
            ? data.filePath
            : fileName,
      provider: this.providerName,
      originalName: file.originalName,
      mimeType: file.mimeType,
      size: file.size,
      folder,
    };
  }

  async delete(key: string): Promise<void> {
    const authHeader = this.getAuthHeader();
    await fetch(
      `https://api.imagekit.io/v1/files/${encodeURIComponent(key)}`,
      {
        method: 'DELETE',
        headers: { Authorization: authHeader },
      },
    ).catch(() => undefined);
  }
}

export class DynamicCloudflareR2Adapter implements StorageProvider {
  readonly providerName = 'cloudflare_r2' as const;
  private client: S3Client | null = null;

  constructor(private readonly credentials: StorageCredentials) {}

  private getRequiredCredentials() {
    const { endpoint, bucket, accessKeyId, secretAccessKey, publicBaseUrl } =
      this.credentials;
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      throw new BadRequestException(
        'Cloudflare R2 credentials (endpoint, bucket, accessKeyId, secretAccessKey) are incomplete',
      );
    }
    return { endpoint, bucket, accessKeyId, secretAccessKey, publicBaseUrl };
  }

  private getClient(): S3Client {
    if (this.client) return this.client;
    const { endpoint, accessKeyId, secretAccessKey } =
      this.getRequiredCredentials();

    this.client = new S3Client({
      region: 'auto',
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    });
    return this.client;
  }

  private buildPublicUrl(key: string): string {
    const { endpoint, bucket, publicBaseUrl } = this.getRequiredCredentials();
    if (publicBaseUrl?.trim()) {
      return `${publicBaseUrl.trim().replace(/\/+$/, '')}/${key}`;
    }
    return `${endpoint.replace(/\/+$/, '')}/${bucket}/${key}`;
  }

  async upload(file: UploadFileInput): Promise<UploadResult> {
    const { bucket } = this.getRequiredCredentials();
    const folder = sanitizeFolder(file.folder);
    const { fileName } = buildSafeFilename(file.originalName, file.mimeType);
    const key = `${folder}/${fileName}`;

    try {
      await this.getClient().send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimeType,
        }),
      );
    } catch (error) {
      throw new BadRequestException(
        `Cloudflare R2 upload failed: ${extractErrorMessage(error)}`,
      );
    }

    return {
      url: this.buildPublicUrl(key),
      key,
      provider: this.providerName,
      originalName: file.originalName,
      mimeType: file.mimeType,
      size: file.size,
      folder,
    };
  }

  async delete(key: string): Promise<void> {
    const { bucket } = this.getRequiredCredentials();
    await this.getClient()
      .send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
      .catch(() => undefined);
  }
}

export class DynamicImgBBAdapter implements StorageProvider {
  readonly providerName = 'imgbb' as const;

  constructor(private readonly credentials: StorageCredentials) {}

  async upload(file: UploadFileInput): Promise<UploadResult> {
    const { imgbbApiKey } = this.credentials;
    if (!imgbbApiKey) {
      throw new BadRequestException(
        'ImgBB API key (imgbbApiKey) is required for uploads',
      );
    }

    const folder = sanitizeFolder(file.folder);
    const { fileName, stem } = buildSafeFilename(
      file.originalName,
      file.mimeType,
    );

    const form = new FormData();
    form.append('image', file.buffer.toString('base64'));
    form.append('name', stem);

    const endpoint = `https://api.imgbb.com/1/upload?key=${encodeURIComponent(imgbbApiKey)}`;
    const response = await fetch(endpoint, { method: 'POST', body: form });
    const json = await parseJsonSafely(response);
    const data = json.data as
      | { display_url?: string; url?: string; id?: string }
      | undefined;

    if (!response.ok || !json.success || typeof data?.display_url !== 'string') {
      const errObj = json.error as { message?: string } | undefined;
      const message =
        errObj?.message ??
        `ImgBB returned HTTP ${response.status} ${response.statusText}`;
      throw new BadRequestException(`ImgBB upload failed: ${message}`);
    }

    return {
      url: data.display_url,
      key: typeof data.id === 'string' ? data.id : fileName,
      provider: this.providerName,
      originalName: file.originalName,
      mimeType: file.mimeType,
      size: file.size,
      folder,
    };
  }

  async delete(): Promise<void> {
    // ImgBB v1 API does not expose a key-authenticated delete endpoint.
  }
}

export function createByosStorageProvider(
  provider: ByosStorageProvider,
  credentials: StorageCredentials,
): StorageProvider | null {
  switch (provider) {
    case 'CLOUDINARY':
      return new DynamicCloudinaryAdapter(credentials);
    case 'IMAGEKIT':
      return new DynamicImageKitAdapter(credentials);
    case 'CLOUDFLARE_R2':
      return new DynamicCloudflareR2Adapter(credentials);
    case 'IMGBB':
      return new DynamicImgBBAdapter(credentials);
    case 'SYSTEM_DEFAULT':
    default:
      return null;
  }
}
