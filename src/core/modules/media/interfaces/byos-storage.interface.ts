export const BYOS_STORAGE_PROVIDERS = [
  'SYSTEM_DEFAULT',
  'CLOUDINARY',
  'IMAGEKIT',
  'CLOUDFLARE_R2',
  'IMGBB',
] as const;

export type ByosStorageProvider = (typeof BYOS_STORAGE_PROVIDERS)[number];

export interface StorageCredentials {
  // Cloudinary
  cloudName?: string;
  apiKey?: string;
  apiSecret?: string;
  // ImageKit
  urlEndpoint?: string;
  publicKey?: string;
  privateKey?: string;
  // Cloudflare R2 (S3-Compatible)
  endpoint?: string;
  bucket?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicBaseUrl?: string;
  // ImgBB
  imgbbApiKey?: string;
}

export const STORAGE_SENSITIVE_FIELDS: ReadonlyArray<keyof StorageCredentials> =
  [
    'apiKey',
    'apiSecret',
    'privateKey',
    'accessKeyId',
    'secretAccessKey',
    'imgbbApiKey',
  ];

export const STORAGE_PROVIDER_FIELDS: Record<
  ByosStorageProvider,
  ReadonlyArray<keyof StorageCredentials>
> = {
  SYSTEM_DEFAULT: [],
  CLOUDINARY: ['cloudName', 'apiKey', 'apiSecret'],
  IMAGEKIT: ['urlEndpoint', 'publicKey', 'privateKey'],
  CLOUDFLARE_R2: [
    'endpoint',
    'bucket',
    'accessKeyId',
    'secretAccessKey',
    'publicBaseUrl',
  ],
  IMGBB: ['imgbbApiKey'],
};

export const STORAGE_PROVIDER_REQUIRED_FIELDS: Record<
  ByosStorageProvider,
  ReadonlyArray<keyof StorageCredentials>
> = {
  SYSTEM_DEFAULT: [],
  CLOUDINARY: ['cloudName', 'apiKey', 'apiSecret'],
  IMAGEKIT: ['urlEndpoint', 'publicKey', 'privateKey'],
  CLOUDFLARE_R2: [
    'endpoint',
    'bucket',
    'accessKeyId',
    'secretAccessKey',
    'publicBaseUrl',
  ],
  IMGBB: ['imgbbApiKey'],
};
