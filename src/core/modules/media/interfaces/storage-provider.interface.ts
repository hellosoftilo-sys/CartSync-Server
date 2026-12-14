import type { StorageProviderType } from '../../../../config/app.config.js';

export const STORAGE_PROVIDER_TOKEN = Symbol('STORAGE_PROVIDER_TOKEN');

export interface UploadedMediaFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface UploadFileInput {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  size: number;
  folder: string;
}

export type UploadProviderName =
  | StorageProviderType
  | 'imagekit'
  | 'cloudflare_r2'
  | 'imgbb';

export interface UploadResult {
  url: string;
  key: string;
  provider: UploadProviderName;
  originalName: string;
  mimeType: string;
  size: number;
  folder: string;
}

export interface StorageProvider {
  readonly providerName: UploadProviderName;
  upload(file: UploadFileInput): Promise<UploadResult>;
  delete(key: string): Promise<void>;
}
