import { Module } from '@nestjs/common';
import { DeadStockController } from './dead-stock.controller.js';
import { DeadStockService } from './dead-stock.service.js';
import { InventoryController } from './inventory.controller.js';
import { InventoryService } from './inventory.service.js';

@Module({
  controllers: [InventoryController, DeadStockController],
  providers: [InventoryService, DeadStockService],
  exports: [InventoryService, DeadStockService],
})
export class InventoryModule {}
