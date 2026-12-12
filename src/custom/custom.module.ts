import { Module } from '@nestjs/common';
import { BranchesModule } from './modules/branches/branches.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { InventoryModule } from './modules/inventory/inventory.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { StockTransfersModule } from './modules/stock-transfers/stock-transfers.module.js';

/**
 * CustomModule is the single entry point for all client-specific business logic,
 * domain modules, and AI agent workflows under `src/custom/modules/`.
 *
 * Register client modules in `imports` and `exports` below without modifying `src/core/`.
 */
@Module({
  imports: [
    BranchesModule,
    CatalogModule,
    InventoryModule,
    StockTransfersModule,
    CustomersModule,
    OrdersModule,
  ],
  providers: [],
  exports: [
    BranchesModule,
    CatalogModule,
    InventoryModule,
    StockTransfersModule,
    CustomersModule,
    OrdersModule,
  ],
})
export class CustomModule {}
