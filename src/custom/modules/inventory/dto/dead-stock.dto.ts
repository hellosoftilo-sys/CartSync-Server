import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto.js';

export type DeadStockScope = 'PRODUCT' | 'VARIANT';

export class QueryDeadStockDto extends PaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([30, 60, 90], {
    message: 'days must be 30, 60, or 90',
  })
  days?: 30 | 60 | 90;

  @IsOptional()
  @IsIn(['PRODUCT', 'VARIANT'], {
    message: 'scope must be PRODUCT or VARIANT',
  })
  scope: DeadStockScope = 'VARIANT';

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;
}

export class QuickDiscountDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  discountPrice?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99.99)
  discountPercent?: number;
}
