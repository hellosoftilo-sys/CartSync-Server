import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  AiStudioStyle,
  LogoPosition,
} from '../../../../generated/prisma/client.js';

export class AiEnhanceImageDto {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  imageUrl?: string;

  @IsOptional()
  @IsEnum(AiStudioStyle)
  stylePreset?: AiStudioStyle;

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => {
    if (value === undefined || value === '') return undefined;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return value.toLowerCase() === 'true';
    return Boolean(value);
  })
  applyLogo?: boolean;

  @IsOptional()
  @IsEnum(LogoPosition)
  logoPosition?: LogoPosition;
}
