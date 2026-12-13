import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional } from 'class-validator';

export class UpdateStoreSettingsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([30, 60, 90], {
    message: 'deadStockAlertDays must be 30, 60, or 90',
  })
  deadStockAlertDays?: number;

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => {
    if (value === undefined) return undefined;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return value.toLowerCase() === 'true';
    return Boolean(value);
  })
  deadStockAlertEnabled?: boolean;
}
