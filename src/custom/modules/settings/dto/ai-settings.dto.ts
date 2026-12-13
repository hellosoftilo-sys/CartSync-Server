import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  AiProvider,
  AiStudioStyle,
  LogoPosition,
} from '../../../../generated/prisma/client.js';

export class UpdateAiSettingsDto {
  @IsOptional()
  @IsEnum(AiProvider)
  aiProvider?: AiProvider;

  /**
   * Plaintext API key submitted by the store owner.
   * Omit or pass empty string to keep the existing stored key.
   * Pass `null` (or `clearAiApiKey: true`) to remove the stored key.
   */
  @IsOptional()
  @IsString()
  @MaxLength(512)
  aiApiKey?: string | null;

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => {
    if (value === undefined) return undefined;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return value.toLowerCase() === 'true';
    return Boolean(value);
  })
  clearAiApiKey?: boolean;

  @IsOptional()
  @IsEnum(AiStudioStyle)
  aiDefaultStyle?: AiStudioStyle;

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => {
    if (value === undefined) return undefined;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return value.toLowerCase() === 'true';
    return Boolean(value);
  })
  autoBrandLogoOverlay?: boolean;

  @IsOptional()
  @IsEnum(LogoPosition)
  logoPosition?: LogoPosition;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  storeLogoUrl?: string | null;
}
