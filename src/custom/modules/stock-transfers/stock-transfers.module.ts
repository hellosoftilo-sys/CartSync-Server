import { Module } from '@nestjs/common';
import { StorefrontModule } from '../../../core/modules/storefront/storefront.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { StockTransfersController } from './stock-transfers.controller.js';
import { StockTransfersService } from './stock-transfers.service.js';

@Module({
  imports: [InventoryModule, StorefrontModule],
  controllers: [StockTransfersController],
  providers: [StockTransfersService],
  exports: [StockTransfersService],
})
export class StockTransfersModule {}
