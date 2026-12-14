import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Role,
  SalesChannel,
  StockMovementType,
  UserStatus,
} from '@prisma/client';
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
      { hasAllPermissions: vi.fn().mockResolvedValue(true) } as never,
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

  it('processes same-price size swap (M -> L) with zero cash movement', async () => {
    const orderItemUpdate = vi.fn().mockResolvedValue({});
    const branchInventoryUpsert = vi.fn().mockResolvedValue({ stockQty: 6 });
    const branchInventoryUpdate = vi.fn().mockResolvedValue({ stockQty: 4 });
    const stockLedgerCreate = vi.fn().mockResolvedValue({});
    const orderExchangeCreate = vi.fn().mockResolvedValue({
      id: 'ex-1',
      createdAt: new Date('2026-12-13T00:00:00Z'),
    });
    const orderUpdate = vi.fn().mockResolvedValue({});

    const tx = {
      order: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ord-1',
          invoiceNo: 'INV-202612-0001',
          status: OrderStatus.COMPLETED,
          grandTotal: 1200,
          paidAmount: 1200,
          dueAmount: 0,
          customerId: null,
          customer: null,
          items: [
            {
              id: 'oi-1',
              variantId: 'var-m',
              productName: 'Polo Shirt',
              variantName: 'Size M',
              sku: 'POLO-M',
              quantity: 1,
              returnedQty: 0,
              unitPrice: 1200,
            },
          ],
        }),
        update: orderUpdate,
      },
      branch: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'b-2',
          name: 'Banani',
          code: 'BN-02',
          isActive: true,
        }),
      },
      orderItem: { update: orderItemUpdate },
      branchInventory: {
        upsert: branchInventoryUpsert,
        findUnique: vi.fn().mockResolvedValue({
          id: 'inv-l',
          stockQty: 5,
          reservedQty: 0,
        }),
        update: branchInventoryUpdate,
      },
      stockLedger: { create: stockLedgerCreate },
      productVariant: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'var-l',
            name: 'Size L',
            sku: 'POLO-L',
            sellingPrice: 1200,
            discountPrice: null,
            product: { name: 'Polo Shirt', isActive: true },
          },
        ]),
      },
      orderExchange: { create: orderExchangeCreate },
    };

    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const service = new OrdersService(
      prisma as never,
      {} as never,
      {} as never,
    );

    const receipt = await service.processExchangeOrReturn(
      'ord-1',
      {
        branchId: 'b-2',
        returnItems: [
          {
            orderItemId: 'oi-1',
            variantId: 'var-m',
            quantity: 1,
            condition: 'RESELLABLE',
          },
        ],
        replacementItems: [{ variantId: 'var-l', quantity: 1 }],
      },
      'cashier-1',
    );

    expect(receipt.exchangeType).toBe('EXCHANGE');
    expect(receipt.orderStatus).toBe(OrderStatus.EXCHANGED);
    expect(receipt.netPayableOrRefund).toBe(0);
    expect(receipt.netPaidAmount).toBe(0);
    expect(receipt.refundAmount).toBe(0);

    expect(branchInventoryUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { branchId_variantId: { branchId: 'b-2', variantId: 'var-m' } },
        update: { stockQty: { increment: 1 } },
      }),
    );
    expect(branchInventoryUpdate).toHaveBeenCalledWith({
      where: { id: 'inv-l' },
      data: { stockQty: { decrement: 1 } },
    });
    expect(stockLedgerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: StockMovementType.RETURN_IN,
          quantity: 1,
        }),
      }),
    );
    expect(stockLedgerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: StockMovementType.EXCHANGE_OUT,
          quantity: -1,
        }),
      }),
    );
  });

  it('processes higher-price garment upgrade with extra cash payment', async () => {
    const orderUpdate = vi.fn().mockResolvedValue({});
    const tx = {
      order: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ord-1',
          invoiceNo: 'INV-202612-0002',
          status: OrderStatus.COMPLETED,
          grandTotal: 1000,
          paidAmount: 1000,
          dueAmount: 0,
          customerId: null,
          customer: null,
          items: [
            {
              id: 'oi-1',
              variantId: 'var-1',
              productName: 'T-Shirt',
              variantName: 'Size M',
              sku: 'TS-M',
              quantity: 1,
              returnedQty: 0,
              unitPrice: 1000,
            },
          ],
        }),
        update: orderUpdate,
      },
      branch: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'b-1',
          name: 'HQ',
          code: 'HQ-01',
          isActive: true,
        }),
      },
      orderItem: { update: vi.fn().mockResolvedValue({}) },
      branchInventory: {
        upsert: vi.fn().mockResolvedValue({ stockQty: 3 }),
        findUnique: vi.fn().mockResolvedValue({
          id: 'inv-2',
          stockQty: 4,
          reservedQty: 0,
        }),
        update: vi.fn().mockResolvedValue({ stockQty: 3 }),
      },
      stockLedger: { create: vi.fn().mockResolvedValue({}) },
      productVariant: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'var-2',
            name: 'Denim Jacket L',
            sku: 'DJ-L',
            sellingPrice: 1800,
            discountPrice: 1650,
            product: { name: 'Denim Jacket', isActive: true },
          },
        ]),
      },
      orderExchange: {
        create: vi.fn().mockResolvedValue({
          id: 'ex-2',
          createdAt: new Date('2026-12-13T00:00:00Z'),
        }),
      },
    };

    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {} as never,
    );

    const receipt = await service.processExchangeOrReturn(
      'ord-1',
      {
        branchId: 'b-1',
        returnItems: [
          {
            orderItemId: 'oi-1',
            variantId: 'var-1',
            quantity: 1,
            condition: 'RESELLABLE',
          },
        ],
        replacementItems: [{ variantId: 'var-2', quantity: 1 }],
        paymentMethod: PaymentMethod.CASH,
      },
      'cashier-1',
    );

    expect(receipt.returnCredit).toBe(1000);
    expect(receipt.replacementTotal).toBe(1650);
    expect(receipt.netPayableOrRefund).toBe(650);
    expect(receipt.netPaidAmount).toBe(650);
    expect(receipt.paymentMethod).toBe(PaymentMethod.CASH);
    expect(orderUpdate).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: expect.objectContaining({
        status: OrderStatus.EXCHANGED,
        hasExchanges: true,
        grandTotal: 1650,
        paidAmount: 1650,
        paymentStatus: PaymentStatus.PAID,
      }),
    });
  });

  it('processes pure return with refund and marks order RETURNED when all items returned', async () => {
    const orderUpdate = vi.fn().mockResolvedValue({});
    const customerUpdate = vi.fn().mockResolvedValue({});
    const stockLedgerCreate = vi.fn().mockResolvedValue({});
    const tx = {
      order: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ord-1',
          invoiceNo: 'INV-202612-0003',
          status: OrderStatus.COMPLETED,
          grandTotal: 1500,
          paidAmount: 1500,
          dueAmount: 0,
          customerId: 'cust-1',
          customer: { id: 'cust-1', dueBalance: 200 },
          items: [
            {
              id: 'oi-1',
              variantId: 'var-1',
              productName: 'Kurti',
              variantName: 'Size S',
              sku: 'KUR-S',
              quantity: 1,
              returnedQty: 0,
              unitPrice: 1500,
            },
          ],
        }),
        update: orderUpdate,
      },
      branch: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'b-1',
          name: 'HQ',
          code: 'HQ-01',
          isActive: true,
        }),
      },
      orderItem: { update: vi.fn().mockResolvedValue({}) },
      branchInventory: {
        findUnique: vi.fn().mockResolvedValue({ stockQty: 2 }),
      },
      stockLedger: { create: stockLedgerCreate },
      customer: { update: customerUpdate },
      orderExchange: {
        create: vi.fn().mockResolvedValue({
          id: 'ex-3',
          createdAt: new Date('2026-12-13T00:00:00Z'),
        }),
      },
    };

    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {} as never,
    );

    const receipt = await service.processExchangeOrReturn(
      'ord-1',
      {
        branchId: 'b-1',
        returnItems: [
          {
            orderItemId: 'oi-1',
            variantId: 'var-1',
            quantity: 1,
            condition: 'DAMAGED',
            reason: 'Zipper broken',
          },
        ],
        replacementItems: [],
        paymentMethod: PaymentMethod.BKASH,
      },
      'cashier-1',
    );

    expect(receipt.exchangeType).toBe('FULL_RETURN');
    expect(receipt.orderStatus).toBe(OrderStatus.RETURNED);
    expect(receipt.netPayableOrRefund).toBe(-1500);
    expect(receipt.dueAdjusted).toBe(200);
    expect(receipt.refundAmount).toBe(1300);

    expect(stockLedgerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: StockMovementType.DAMAGE,
          quantity: 0,
        }),
      }),
    );
    expect(customerUpdate).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { dueBalance: { decrement: 200 } },
    });
    expect(orderUpdate).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: expect.objectContaining({
        status: OrderStatus.RETURNED,
        paymentStatus: PaymentStatus.REFUNDED,
      }),
    });
  });

  it('prevents duplicate return exceeding purchased quantity', async () => {
    const tx = {
      order: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ord-1',
          invoiceNo: 'INV-202612-0004',
          status: OrderStatus.EXCHANGED,
          grandTotal: 1000,
          paidAmount: 1000,
          dueAmount: 0,
          customerId: null,
          customer: null,
          items: [
            {
              id: 'oi-1',
              variantId: 'var-1',
              productName: 'Shirt',
              variantName: 'M',
              sku: 'SH-M',
              quantity: 2,
              returnedQty: 2,
              unitPrice: 500,
            },
          ],
        }),
      },
      branch: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'b-1',
          name: 'HQ',
          code: 'HQ-01',
          isActive: true,
        }),
      },
    };

    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.processExchangeOrReturn(
        'ord-1',
        {
          branchId: 'b-1',
          returnItems: [
            {
              orderItemId: 'oi-1',
              variantId: 'var-1',
              quantity: 1,
              condition: 'RESELLABLE',
            },
          ],
        },
        'cashier-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws 403 Forbidden when a user without pos.apply_discount attempts a manual POS cart discount', async () => {
    const prisma = {
      $transaction: vi.fn(),
    };
    const permissionsService = {
      hasAllPermissions: vi.fn().mockResolvedValue(false),
    };
    const service = new OrdersService(
      prisma as never,
      {} as never,
      {} as never,
      permissionsService as never,
    );

    await expect(
      service.posCheckout(
        {
          branchId: 'b-1',
          items: [{ variantId: 'var-1', quantity: 1 }],
          discountAmount: 100,
        },
        {
          id: 'user-salesman',
          email: 'salesman@cartsync.local',
          name: 'POS Cashier',
          role: Role.USER,
          customRoleId: 'role-salesman',
          status: UserStatus.ACTIVE,
          mustChangePassword: false,
        },
      ),
    ).rejects.toThrow(
      new ForbiddenException(
        'You do not have permission to apply manual discounts',
      ),
    );
    expect(permissionsService.hasAllPermissions).toHaveBeenCalledWith(
      'user-salesman',
      ['pos.apply_discount'],
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns existing order idempotently when duplicate clientOrderId is provided', async () => {
    const existingOrder = {
      id: 'ord-existing',
      invoiceNo: 'INV-202612-0042',
      clientOrderId: 'pos-term-1-0042',
      offlineReceiptNo: 'OFF-0042',
      isOfflineSynced: true,
      channel: SalesChannel.POS,
      status: OrderStatus.COMPLETED,
    };
    const applyMovementInTx = vi.fn();
    const onDuplicate = vi.fn();
    const prisma = {
      order: {
        findUnique: vi.fn().mockResolvedValue(existingOrder),
      },
      $transaction: vi.fn(),
    };

    const service = new OrdersService(
      prisma as never,
      { applyMovementInTx } as never,
      new CustomersService(prisma as never),
      { hasAllPermissions: vi.fn().mockResolvedValue(true) } as never,
    );

    const result = await service.posCheckout(
      {
        branchId: 'b-1',
        clientOrderId: 'pos-term-1-0042',
        offlineReceiptNo: 'OFF-0042',
        items: [{ variantId: 'var-1', quantity: 1 }],
      },
      'cashier-1',
      onDuplicate,
    );

    expect(result).toBe(existingOrder);
    expect(onDuplicate).toHaveBeenCalledTimes(1);
    expect(prisma.order.findUnique).toHaveBeenCalledWith({
      where: { clientOrderId: 'pos-term-1-0042' },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        customer: true,
        items: true,
      },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(applyMovementInTx).not.toHaveBeenCalled();
  });

  it('preserves soldAt as createdAt, marks isOfflineSynced, and allows negative stock on offline sync', async () => {
    const applyMovementInTx = vi.fn().mockResolvedValue({});
    const orderCreate = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'ord-offline-1',
      ...data,
    }));
    const soldAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    const tx = {
      branch: {
        findUnique: vi.fn().mockResolvedValue({ id: 'b-1', isActive: true }),
      },
      productVariant: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'var-1',
            name: 'Size M',
            sku: 'SKU-1',
            costPrice: 300,
            sellingPrice: 500,
            discountPrice: null,
            product: { name: 'Shirt', isActive: true },
          },
        ]),
      },
      order: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: orderCreate,
      },
    };

    const prisma = {
      order: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const service = new OrdersService(
      prisma as never,
      { applyMovementInTx } as never,
      new CustomersService(prisma as never),
      { hasAllPermissions: vi.fn().mockResolvedValue(true) } as never,
    );

    const result = await service.posCheckout(
      {
        branchId: 'b-1',
        clientOrderId: 'pos-term-1-0099',
        offlineReceiptNo: 'OFF-0099',
        soldAt,
        items: [{ variantId: 'var-1', quantity: 1 }],
      },
      'cashier-1',
    );

    expect(result.isOfflineSynced).toBe(true);
    expect(result.offlineReceiptNo).toBe('OFF-0099');
    expect(result.clientOrderId).toBe('pos-term-1-0099');
    expect(result.createdAt).toEqual(new Date(soldAt));
    expect(applyMovementInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        allowNegativeStock: true,
      }),
    );
  });

  it('rejects soldAt timestamps in the future or older than 7 days', async () => {
    const prisma = {
      order: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(),
    };
    const service = new OrdersService(
      prisma as never,
      { applyMovementInTx: vi.fn() } as never,
      new CustomersService(prisma as never),
      { hasAllPermissions: vi.fn().mockResolvedValue(true) } as never,
    );

    const futureDate = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await expect(
      service.posCheckout({
        branchId: 'b-1',
        soldAt: futureDate,
        items: [{ variantId: 'var-1', quantity: 1 }],
      }),
    ).rejects.toThrow(BadRequestException);

    const eightDaysAgo = new Date(
      Date.now() - 8 * 24 * 60 * 60 * 1000,
    ).toISOString();
    await expect(
      service.posCheckout({
        branchId: 'b-1',
        soldAt: eightDaysAgo,
        items: [{ variantId: 'var-1', quantity: 1 }],
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
