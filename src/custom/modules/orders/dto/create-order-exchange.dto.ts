import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaymentMethod } from '../../../../generated/prisma/client.js';

export const RETURN_ITEM_CONDITIONS = ['RESELLABLE', 'DAMAGED'] as const;
export type ReturnItemCondition = (typeof RETURN_ITEM_CONDITIONS)[number];

export class ReturnExchangeItemDto {
  @IsUUID()
  orderItemId!: string;

  @IsUUID()
  variantId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity!: number;

  @IsIn(RETURN_ITEM_CONDITIONS)
  condition!: ReturnItemCondition;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class ReplacementExchangeItemDto {
  @IsUUID()
  variantId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity!: number;
}

export class CreateOrderExchangeDto {
  @IsUUID()
  branchId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ReturnExchangeItemDto)
  returnItems!: ReturnExchangeItemDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReplacementExchangeItemDto)
  replacementItems?: ReplacementExchangeItemDto[];

  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
