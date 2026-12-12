import { Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto.js';

export const PETTY_CASH_PAYMENT_SOURCES = [
  'CASH_DRAWER',
  'BKASH_MERCHANT',
  'OTHER',
] as const;
export type PettyCashPaymentSource =
  (typeof PETTY_CASH_PAYMENT_SOURCES)[number];

export const CASH_SHIFT_STATUSES = ['OPEN', 'CLOSED'] as const;
export type CashShiftStatus = (typeof CASH_SHIFT_STATUSES)[number];

export class ActiveShiftQueryDto {
  @IsUUID()
  branchId!: string;
}

export class OpenCashShiftDto {
  @IsUUID()
  branchId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  openingCash!: number;
}

export class RecordPettyCashExpenseDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  category!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  description!: string;

  @IsOptional()
  @IsIn(PETTY_CASH_PAYMENT_SOURCES)
  paymentSource?: PettyCashPaymentSource;
}

export class CloseCashShiftDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  countedCash!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  closingNote?: string;
}

export class QueryCashShiftsDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsIn(CASH_SHIFT_STATUSES)
  status?: CashShiftStatus;
}
