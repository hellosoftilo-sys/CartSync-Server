import { Controller, Get, Query } from '@nestjs/common';
import {
  type AuthenticatedUser,
  CurrentUser,
  RequirePermissions,
  ResponseMessage,
} from '../../../core/common/decorators/index.js';
import { AnalyticsService } from './analytics.service.js';
import { QueryAnalyticsOverviewDto } from './dto/analytics.dto.js';

@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('overview')
  @RequirePermissions('orders.view')
  @ResponseMessage('Analytics fetched successfully')
  getOverview(
    @Query() query: QueryAnalyticsOverviewDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.analyticsService.getOverview(query, user);
  }
}
