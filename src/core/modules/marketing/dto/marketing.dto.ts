import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export const COUPON_DISCOUNT_TYPES = ['FLAT', 'PERCENTAGE'] as const;
export type CouponDiscountType = (typeof COUPON_DISCOUNT_TYPES)[number];

export const CAMPAIGN_CHANNELS = ['WHATSAPP', 'SMS'] as const;
export type CampaignChannel = (typeof CAMPAIGN_CHANNELS)[number];

export const AUDIENCE_SEGMENTS = [
  'ALL_CUSTOMERS',
  'VIP_REPEAT',
  'INACTIVE_60_DAYS',
] as const;
export type AudienceSegment = (typeof AUDIENCE_SEGMENTS)[number];

export class UpsertStoreBannerDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  headline!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  badgeText?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  ctaText?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  ctaLink?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  couponCode?: string | null;

  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreatePromoCouponDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title!: string;

  @IsIn(COUPON_DISCOUNT_TYPES)
  discountType!: CouponDiscountType;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  discountValue!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  minOrderAmount?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  maxDiscountAmount?: number | null;

  @IsISO8601()
  validUntil!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  usageLimit?: number | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ValidateCouponDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  code!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  subtotal!: number;
}

export class SendCampaignDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @IsOptional()
  @IsIn(CAMPAIGN_CHANNELS)
  channel?: CampaignChannel;

  @IsIn(AUDIENCE_SEGMENTS)
  audienceSegment!: AudienceSegment;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  messageTemplate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  couponCode?: string | null;
}
