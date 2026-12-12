import { IsIn, IsOptional, IsUUID } from 'class-validator';

export type AnalyticsRange = 'today' | '7d' | '30d';

export class QueryAnalyticsOverviewDto {
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsIn(['today', '7d', '30d'])
  range?: AnalyticsRange = '7d';
}
