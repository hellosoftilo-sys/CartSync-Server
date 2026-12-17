import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const STOREFRONT_SORT_OPTIONS = [
  'newest',
  'price_asc',
  'price_desc',
] as const;
export type StorefrontSortOption = (typeof STOREFRONT_SORT_OPTIONS)[number];

export const DELIVERY_ZONES = ['INSIDE_DHAKA', 'OUTSIDE_DHAKA'] as const;
export type DeliveryZone = (typeof DELIVERY_ZONES)[number];

export const STOREFRONT_PAYMENT_METHODS = ['COD', 'BKASH', 'ONLINE'] as const;
export type StorefrontPaymentMethod =
  (typeof STOREFRONT_PAYMENT_METHODS)[number];

export class StorefrontHomeQueryDto {
  @IsOptional()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  includeOutOfStock?: boolean;
}

export class StorefrontProductsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(140)
  categorySlug?: string;

  @IsOptional()
  @IsUUID()
  brandId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  size?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  color?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minPrice?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxPrice?: number;

  @IsOptional()
  @IsIn(STOREFRONT_SORT_OPTIONS)
  sort: StorefrontSortOption = 'newest';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @IsOptional()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  includeOutOfStock?: boolean;
}

export class StorefrontCheckoutItemDto {
  @IsUUID()
  variantId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  quantity!: number;
}

export class StorefrontCheckoutDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  customerName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  customerPhone!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  customerEmail?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  shippingAddress!: string;

  @IsIn(DELIVERY_ZONES)
  deliveryZone!: DeliveryZone;

  @IsIn(STOREFRONT_PAYMENT_METHODS)
  paymentMethod!: StorefrontPaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  couponCode?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  redeemPoints?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  referralCode?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => StorefrontCheckoutItemDto)
  items!: StorefrontCheckoutItemDto[];
}

export class StorefrontTrackOrderQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  orderNo!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  phone!: string;
}
