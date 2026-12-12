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
import { Role } from '../../../generated/prisma/client.js';
import {
  type AuthenticatedUser,
  CurrentUser,
  Public,
  RequirePermissions,
  ResponseMessage,
  Roles,
} from '../../../core/common/decorators/index.js';
import {
  QueryInventoryDto,
  QueryStockLedgerDto,
  RecordStockMovementDto,
  UpdateLowStockAlertDto,
} from './dto/inventory.dto.js';
import { InventoryService } from './inventory.service.js';

@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get()
  @RequirePermissions('inventory.view')
  @ResponseMessage('Inventory fetched successfully')
  findAll(
    @Query() query: QueryInventoryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.inventoryService.findAllInventory(query, user);
  }

  @Get('ledger')
  @RequirePermissions('inventory.view')
  @ResponseMessage('Stock ledger fetched successfully')
  findLedger(@Query() query: QueryStockLedgerDto) {
    return this.inventoryService.findLedger(query);
  }

  @Public()
  @Get('online-availability/:variantId')
  @ResponseMessage('Online stock availability fetched successfully')
  getOnlineAvailability(@Param('variantId', ParseUUIDPipe) variantId: string) {
    return this.inventoryService.getOnlineAvailableStock(variantId);
  }

  @Post('movements')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('inventory.adjust')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Stock movement recorded successfully')
  recordMovement(
    @Body() dto: RecordStockMovementDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.inventoryService.recordMovement(dto, actor.id);
  }

  @Patch(':branchId/:variantId/alert')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('inventory.adjust')
  @ResponseMessage('Low stock alert threshold updated successfully')
  updateLowStockAlert(
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: UpdateLowStockAlertDto,
  ) {
    return this.inventoryService.updateLowStockAlert(
      branchId,
      variantId,
      dto.lowStockAlert,
    );
  }
}
