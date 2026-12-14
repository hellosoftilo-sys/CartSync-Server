/*
  Warnings:

  - A unique constraint covering the columns `[client_order_id]` on the table `orders` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "client_order_id" TEXT,
ADD COLUMN     "is_offline_synced" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "offline_receipt_no" TEXT;

-- AlterTable
ALTER TABLE "store_settings" ADD COLUMN     "dead_stock_alert_days" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "dead_stock_alert_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "last_dead_stock_alert_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "order_items_variantId_idx" ON "order_items"("variantId");

-- CreateIndex
CREATE INDEX "order_items_orderId_idx" ON "order_items"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "orders_client_order_id_key" ON "orders"("client_order_id");

-- CreateIndex
CREATE INDEX "orders_status_createdAt_idx" ON "orders"("status", "createdAt");

-- CreateIndex
CREATE INDEX "orders_branchId_status_createdAt_idx" ON "orders"("branchId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "product_variants_productId_createdAt_idx" ON "product_variants"("productId", "createdAt");
