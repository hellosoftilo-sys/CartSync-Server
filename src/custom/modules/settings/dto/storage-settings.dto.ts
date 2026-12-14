import { Type } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  BYOS_STORAGE_PROVIDERS,
  type ByosStorageProvider,
  type StorageCredentials,
} from '../../../../core/modules/media/interfaces/byos-storage.interface.js';

export class StorageCredentialsDto implements StorageCredentials {
  @IsOptional()
  @IsString()
  @MaxLength(256)
  cloudName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  apiKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  apiSecret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  urlEndpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  publicKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  privateKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  endpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  bucket?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  accessKeyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  secretAccessKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  publicBaseUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  imgbbApiKey?: string;
}

export class UpdateStorageSettingsDto {
  @IsIn(BYOS_STORAGE_PROVIDERS)
  provider!: ByosStorageProvider;

  @IsOptional()
  @ValidateNested()
  @Type(() => StorageCredentialsDto)
  credentials?: StorageCredentialsDto;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  cloudName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  apiKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  apiSecret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  urlEndpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  publicKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  privateKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  endpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  bucket?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  accessKeyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  secretAccessKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  publicBaseUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  imgbbApiKey?: string;
}

export class TestStorageSettingsDto {
  @IsOptional()
  @IsIn(BYOS_STORAGE_PROVIDERS)
  provider?: ByosStorageProvider;

  @IsOptional()
  @ValidateNested()
  @Type(() => StorageCredentialsDto)
  credentials?: StorageCredentialsDto;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  cloudName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  apiKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  apiSecret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  urlEndpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  publicKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  privateKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  endpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  bucket?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  accessKeyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  secretAccessKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  publicBaseUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  imgbbApiKey?: string;
}
