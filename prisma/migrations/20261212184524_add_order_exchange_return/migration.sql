-- AlterEnum
ALTER TYPE "OrderStatus" ADD VALUE 'EXCHANGED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "StockMovementType" ADD VALUE 'RETURN_IN';
ALTER TYPE "StockMovementType" ADD VALUE 'DAMAGE';
ALTER TYPE "StockMovementType" ADD VALUE 'EXCHANGE_IN';
ALTER TYPE "StockMovementType" ADD VALUE 'EXCHANGE_OUT';

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "returnedQty" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "hasExchanges" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "order_exchanges" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "processedById" TEXT,
    "exchangeType" TEXT NOT NULL,
    "returnedItems" JSONB NOT NULL,
    "replacementItems" JSONB NOT NULL,
    "returnCredit" DECIMAL(12,2) NOT NULL,
    "replacementTotal" DECIMAL(12,2) NOT NULL,
    "netPayableOrRefund" DECIMAL(12,2) NOT NULL,
    "dueAdjusted" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "refundAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "paymentMethod" "PaymentMethod",
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_exchanges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_exchanges_orderId_idx" ON "order_exchanges"("orderId");

-- CreateIndex
CREATE INDEX "order_exchanges_branchId_idx" ON "order_exchanges"("branchId");

-- AddForeignKey
ALTER TABLE "order_exchanges" ADD CONSTRAINT "order_exchanges_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_exchanges" ADD CONSTRAINT "order_exchanges_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
