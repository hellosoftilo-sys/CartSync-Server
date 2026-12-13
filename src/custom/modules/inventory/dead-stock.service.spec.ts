import { BadRequestException, NotFoundException } from '@nestjs/common';
import { NotificationChannel } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeadStockService } from './dead-stock.service.js';

describe('DeadStockService', () => {
  let service: DeadStockService;
  let prismaMock: {
    storeSettings: {
      findUnique: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
    };
    productVariant: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    orderItem: {
      groupBy: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    user: {
      findMany: ReturnType<typeof vi.fn>;
    };
  };
  let notificationMock: {
    dispatch: ReturnType<typeof vi.fn>;
  };

  const daysAgo = (days: number) =>
    new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  beforeEach(() => {
    prismaMock = {
      storeSettings: {
        findUnique: vi.fn(),
        upsert: vi.fn(),
      },
      productVariant: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      orderItem: {
        groupBy: vi.fn(),
        findMany: vi.fn(),
      },
      user: {
        findMany: vi.fn(),
      },
    };

    notificationMock = {
      dispatch: vi.fn().mockResolvedValue({
        inAppCreated: 2,
        pushSent: 0,
        emailSent: false,
      }),
    };

    service = new DeadStockService(
      prismaMock as any,
      notificationMock as any,
    );
  });

  it('detects dead-stock variants, excludes newly added & recently sold variants, and sorts by blockedCapital DESC', async () => {
    prismaMock.storeSettings.findUnique.mockResolvedValue({
      deadStockAlertDays: 60,
    });

    const vDeadHigh = {
      id: 'v-dead-high',
      productId: 'p-1',
      name: 'Size L / Black',
      sku: 'SKU-HIGH',
      barcode: '111111111111',
      costPrice: 1000,
      sellingPrice: 1500,
      discountPrice: null,
      createdAt: daysAgo(120),
      product: {
        id: 'p-1',
        name: 'Winter Jacket',
        thumbnailUrl: null,
        category: { name: 'Outerwear' },
      },
      inventories: [{ stockQty: 10 }, { stockQty: 5 }],
    };

    const vDeadOldSale = {
      id: 'v-dead-old-sale',
      productId: 'p-2',
      name: 'Size M / Blue',
      sku: 'SKU-OLD',
      barcode: '222222222222',
      costPrice: 500,
      sellingPrice: 900,
      discountPrice: 800,
      createdAt: daysAgo(150),
      product: {
        id: 'p-2',
        name: 'Denim Shirt',
        thumbnailUrl: 'https://cdn.example.com/shirt.jpg',
        category: { name: 'Shirts' },
      },
      inventories: [{ stockQty: 4 }],
    };

    const vRecentSold = {
      id: 'v-recent-sold',
      productId: 'p-3',
      name: 'Default',
      sku: 'SKU-SOLD',
      barcode: '333333333333',
      costPrice: 400,
      sellingPrice: 700,
      discountPrice: null,
      createdAt: daysAgo(100),
      product: {
        id: 'p-3',
        name: 'Active Tee',
        thumbnailUrl: null,
        category: null,
      },
      inventories: [{ stockQty: 8 }],
    };

    const vNewArrival = {
      id: 'v-new',
      productId: 'p-4',
      name: 'Default',
      sku: 'SKU-NEW',
      barcode: '444444444444',
      costPrice: 800,
      sellingPrice: 1200,
      discountPrice: null,
      createdAt: daysAgo(5),
      product: {
        id: 'p-4',
        name: 'New Arrival',
        thumbnailUrl: null,
        category: null,
      },
      inventories: [{ stockQty: 10 }],
    };

    prismaMock.productVariant.findMany.mockResolvedValue([
      vDeadOldSale,
      vDeadHigh,
      vRecentSold,
      vNewArrival,
    ]);

    prismaMock.orderItem.groupBy.mockResolvedValue([
      { variantId: 'v-recent-sold' },
    ]);

    const sold80DaysAgo = daysAgo(80);
    prismaMock.orderItem.findMany.mockResolvedValue([
      {
        variantId: 'v-dead-old-sale',
        order: { createdAt: sold80DaysAgo },
      },
    ]);

    const result = await service.getDeadStock({
      scope: 'VARIANT',
      page: 1,
      limit: 20,
    });

    expect(result.summary).toEqual({
      thresholdDays: 60,
      totalUnsoldItems: 2,
      totalBlockedUnits: 19,
      totalBlockedCapital: 17000,
      potentialRetailValue: 26100,
    });

    expect(result.items).toHaveLength(2);
    expect(result.items[0].variantId).toBe('v-dead-high');
    expect(result.items[0].blockedCapital).toBe(15000);
    expect(result.items[0].lastSoldAt).toBeNull();
    expect(result.items[0].daysUnsold).toBeGreaterThanOrEqual(119);

    expect(result.items[1].variantId).toBe('v-dead-old-sale');
    expect(result.items[1].blockedCapital).toBe(2000);
    expect(result.items[1].lastSoldAt).toEqual(sold80DaysAgo);
    expect(result.items[1].daysUnsold).toBeGreaterThanOrEqual(79);
  });

  it('filters PRODUCT scope to only products where 100% of in-stock variants had zero sales', async () => {
    const p1v1 = {
      id: 'p1-v1',
      productId: 'p-1',
      name: 'S',
      sku: 'P1-S',
      barcode: '101',
      costPrice: 200,
      sellingPrice: 400,
      discountPrice: null,
      createdAt: daysAgo(90),
      product: {
        id: 'p-1',
        name: 'Partial Product',
        thumbnailUrl: null,
        category: { name: 'Tops' },
      },
      inventories: [{ stockQty: 5 }],
    };

    const p1v2 = {
      id: 'p1-v2',
      productId: 'p-1',
      name: 'M',
      sku: 'P1-M',
      barcode: '102',
      costPrice: 200,
      sellingPrice: 400,
      discountPrice: null,
      createdAt: daysAgo(90),
      product: {
        id: 'p-1',
        name: 'Partial Product',
        thumbnailUrl: null,
        category: { name: 'Tops' },
      },
      inventories: [{ stockQty: 5 }],
    };

    const p2v1 = {
      id: 'p2-v1',
      productId: 'p-2',
      name: 'L',
      sku: 'P2-L',
      barcode: '201',
      costPrice: 300,
      sellingPrice: 600,
      discountPrice: null,
      createdAt: daysAgo(90),
      product: {
        id: 'p-2',
        name: 'Fully Dead Product',
        thumbnailUrl: null,
        category: { name: 'Tops' },
      },
      inventories: [{ stockQty: 10 }],
    };

    prismaMock.productVariant.findMany.mockResolvedValue([p1v1, p1v2, p2v1]);
    prismaMock.orderItem.groupBy.mockResolvedValue([{ variantId: 'p1-v2' }]);
    prismaMock.orderItem.findMany.mockResolvedValue([]);

    const result = await service.getDeadStock({
      days: 30,
      scope: 'PRODUCT',
      page: 1,
      limit: 20,
    });

    expect(result.summary.totalUnsoldItems).toBe(1);
    expect(result.items[0].productId).toBe('p-2');
    expect(result.items[0].variantId).toBeUndefined();
    expect(result.items[0].blockedCapital).toBe(3000);
  });

  it('applies quick discount by percentage and validates bounds', async () => {
    prismaMock.productVariant.findUnique.mockResolvedValue({
      id: 'v-1',
      productId: 'p-1',
      name: 'Default',
      sku: 'SKU-1',
      sellingPrice: 1000,
      discountPrice: null,
    });
    prismaMock.productVariant.update.mockResolvedValue({
      id: 'v-1',
      productId: 'p-1',
      name: 'Default',
      sku: 'SKU-1',
      sellingPrice: 1000,
      discountPrice: 750,
    });

    const updated = await service.applyQuickDiscount('v-1', {
      discountPercent: 25,
    });

    expect(updated.discountPrice).toBe(750);
    expect(prismaMock.productVariant.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'v-1' },
        data: { discountPrice: 750 },
      }),
    );

    await expect(
      service.applyQuickDiscount('v-1', { discountPrice: 1200 }),
    ).rejects.toThrow(BadRequestException);

    prismaMock.productVariant.findUnique.mockResolvedValue(null);
    await expect(
      service.applyQuickDiscount('missing', { discountPrice: 500 }),
    ).rejects.toThrow(NotFoundException);
  });

  it('skips cron alert when disabled or sent within 24 hours, and dispatches notification when due', async () => {
    prismaMock.storeSettings.findUnique.mockResolvedValue({
      deadStockAlertDays: 60,
      deadStockAlertEnabled: false,
      lastDeadStockAlertAt: null,
    });

    const disabledResult = await service.runDeadStockAlertCheck({
      force: false,
    });
    expect(disabledResult.triggered).toBe(false);

    prismaMock.storeSettings.findUnique.mockResolvedValue({
      deadStockAlertDays: 60,
      deadStockAlertEnabled: true,
      lastDeadStockAlertAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });

    const recentResult = await service.runDeadStockAlertCheck({ force: false });
    expect(recentResult.triggered).toBe(false);

    prismaMock.storeSettings.findUnique.mockResolvedValue({
      deadStockAlertDays: 60,
      deadStockAlertEnabled: true,
      lastDeadStockAlertAt: daysAgo(2),
    });
    prismaMock.productVariant.findMany.mockResolvedValue([
      {
        id: 'v-1',
        productId: 'p-1',
        name: 'Default',
        sku: 'SKU-1',
        barcode: '111',
        costPrice: 1000,
        sellingPrice: 1500,
        discountPrice: null,
        createdAt: daysAgo(90),
        product: {
          id: 'p-1',
          name: 'Winter Coat',
          thumbnailUrl: null,
          category: null,
        },
        inventories: [{ stockQty: 5 }],
      },
    ]);
    prismaMock.orderItem.groupBy.mockResolvedValue([]);
    prismaMock.orderItem.findMany.mockResolvedValue([]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: 'admin-1' },
      { id: 'admin-2' },
    ]);
    prismaMock.storeSettings.upsert.mockResolvedValue({});

    const triggeredResult = await service.runDeadStockAlertCheck({
      force: false,
    });

    expect(triggeredResult.triggered).toBe(true);
    expect(triggeredResult.totalUnsoldItems).toBe(1);
    expect(triggeredResult.totalBlockedCapital).toBe(5000);
    expect(triggeredResult.notificationsCreated).toBe(2);

    expect(notificationMock.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        userIds: ['admin-1', 'admin-2'],
        type: 'WARNING',
        link: '/inventory/dead-stock',
        channels: [NotificationChannel.IN_APP],
      }),
    );
    expect(prismaMock.storeSettings.upsert).toHaveBeenCalledTimes(1);
  });
});
