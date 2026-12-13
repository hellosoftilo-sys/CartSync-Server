import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import {
  RequirePermissions,
  ResponseMessage,
  Roles,
} from '../../../core/common/decorators/index.js';
import { DeadStockService } from './dead-stock.service.js';
import {
  QueryDeadStockDto,
  QuickDiscountDto,
} from './dto/dead-stock.dto.js';

@Controller('inventory/dead-stock')
export class DeadStockController {
  constructor(private readonly deadStockService: DeadStockService) {}

  @Get()
  @RequirePermissions('inventory.view')
  @ResponseMessage('Dead-stock report fetched successfully')
  getDeadStock(@Query() query: QueryDeadStockDto) {
    return this.deadStockService.getDeadStock(query);
  }

  @Patch(':variantId/quick-discount')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('inventory.adjust')
  @ResponseMessage('Variant quick discount updated successfully')
  applyQuickDiscount(
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: QuickDiscountDto,
  ) {
    return this.deadStockService.applyQuickDiscount(variantId, dto);
  }

  @Post('run-alert-check')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('inventory.view')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Dead-stock alert check executed successfully')
  runAlertCheck() {
    return this.deadStockService.runDeadStockAlertCheck({ force: true });
  }
}
