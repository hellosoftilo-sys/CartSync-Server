import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  SalesChannel,
  StockMovementType,
} from '../../../generated/prisma/client.js';
import { CustomersService } from '../customers/customers.service.js';
import { OrdersService } from './orders.service.js';

describe('OrdersService', () => {
  it('completes POS split/partial checkout, deducts POS_SALE stock, and increments customer dueBalance', async () => {
    const applyMovementInTx = vi.fn().mockResolvedValue({});
    const customerUpdate = vi.fn().mockResolvedValue({});
    const orderCreate = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'ord-1',
      ...data,
    }));

    const tx = {
      branch: {
        findUnique: vi.fn().mockResolvedValue({ id: 'b-1', isActive: true }),
      },
      customer: {
        findUnique: vi.fn().mockResolvedValue({ id: 'cust-1', phone: '01700' }),
        update: customerUpdate,
      },
      productVariant: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'var-1',
            name: 'Size L',
            sku: 'SKU-1',
            costPrice: 300,
            sellingPrice: 500,
            discountPrice: null,
            product: { name: 'T-Shirt', isActive: true },
          },
        ]),
      },
      order: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: orderCreate,
      },
    };

    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const customersService = new CustomersService(prisma as never);
    const service = new OrdersService(
      prisma as never,
      { applyMovementInTx } as never,
      customersService,
    );

    const result = await service.posCheckout(
      {
        branchId: 'b-1',
        customerId: 'cust-1',
        items: [{ variantId: 'var-1', quantity: 2 }],
        paymentMethod: PaymentMethod.SPLIT,
        paymentDetails: [
          { method: PaymentMethod.CASH, amount: 400 },
          { method: PaymentMethod.BKASH, amount: 300, trxId: 'TRX-1' },
        ],
      },
      'cashier-1',
    );

    expect(result.channel).toBe(SalesChannel.POS);
    expect(result.status).toBe(OrderStatus.COMPLETED);
    expect(result.grandTotal).toBe(1000);
    expect(result.paidAmount).toBe(700);
    expect(result.dueAmount).toBe(300);
    expect(result.paymentStatus).toBe(PaymentStatus.PARTIAL);

    expect(applyMovementInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        branchId: 'b-1',
        variantId: 'var-1',
        type: StockMovementType.POS_SALE,
        quantity: 2,
      }),
    );

    expect(customerUpdate).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { dueBalance: { increment: 300 } },
    });
  });

  it('rejects walk-in POS due sale without customer', async () => {
    const tx = {
      branch: {
        findUnique: vi.fn().mockResolvedValue({ id: 'b-1', isActive: true }),
      },
      productVariant: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'var-1',
            name: 'Default',
            sku: 'SKU-1',
            costPrice: 100,
            sellingPrice: 200,
            discountPrice: null,
            product: { name: 'Cap', isActive: true },
          },
        ]),
      },
    };
    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const customersService = new CustomersService(prisma as never);
    const service = new OrdersService(
      prisma as never,
      { applyMovementInTx: vi.fn() } as never,
      customersService,
    );

    await expect(
      service.posCheckout({
        branchId: 'b-1',
        items: [{ variantId: 'var-1', quantity: 1 }],
        paymentMethod: PaymentMethod.DUE,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('fulfills reserved stock when online order transitions from PACKED to SHIPPED', async () => {
    const applyMovementInTx = vi.fn().mockResolvedValue({});
    const tx = {
      order: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ord-1',
          invoiceNo: 'INV-202612-0001',
          branchId: 'b-1',
          status: OrderStatus.PACKED,
          paidAmount: 0,
          dueAmount: 500,
          paymentStatus: PaymentStatus.UNPAID,
          customerId: 'cust-1',
          note: null,
          items: [{ variantId: 'var-1', quantity: 3 }],
        }),
        update: vi.fn().mockResolvedValue({
          id: 'ord-1',
          status: OrderStatus.SHIPPED,
        }),
      },
    };
    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const service = new OrdersService(
      prisma as never,
      { applyMovementInTx } as never,
      {} as never,
    );

    const updated = await service.updateStatus(
      'ord-1',
      { status: OrderStatus.SHIPPED },
      'admin-1',
    );

    expect(updated.status).toBe(OrderStatus.SHIPPED);
    expect(applyMovementInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        branchId: 'b-1',
        variantId: 'var-1',
        type: StockMovementType.ONLINE_FULFILL,
        quantity: 3,
      }),
    );
  });
});
