import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module.js';
import { StockTransfersController } from './stock-transfers.controller.js';
import { StockTransfersService } from './stock-transfers.service.js';

@Module({
  imports: [InventoryModule],
  controllers: [StockTransfersController],
  providers: [StockTransfersService],
  exports: [StockTransfersService],
})
export class StockTransfersModule {}
