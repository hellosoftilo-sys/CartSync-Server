import { Module } from '@nestjs/common';
import { StorefrontModule } from '../../../core/modules/storefront/storefront.module.js';
import { DeadStockController } from './dead-stock.controller.js';
import { DeadStockService } from './dead-stock.service.js';
import { InventoryController } from './inventory.controller.js';
import { InventoryService } from './inventory.service.js';

@Module({
  imports: [StorefrontModule],
  controllers: [InventoryController, DeadStockController],
  providers: [InventoryService, DeadStockService],
  exports: [InventoryService, DeadStockService],
})
export class InventoryModule {}
