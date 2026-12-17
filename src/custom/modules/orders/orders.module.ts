import { Module } from '@nestjs/common';
import { LoyaltyModule } from '../../../core/modules/loyalty/loyalty.module.js';
import { MarketingModule } from '../../../core/modules/marketing/marketing.module.js';
import { StorefrontModule } from '../../../core/modules/storefront/storefront.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';

@Module({
  imports: [
    InventoryModule,
    CustomersModule,
    MarketingModule,
    LoyaltyModule,
    StorefrontModule,
  ],
  controllers: [OrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
