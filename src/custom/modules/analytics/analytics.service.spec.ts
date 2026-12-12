import { describe, expect, it, vi } from 'vitest';
import {
  OrderStatus,
  Role,
  SalesChannel,
  UserStatus,
} from '../../../generated/prisma/client.js';
import { AnalyticsService } from './analytics.service.js';

describe('AnalyticsService', () => {
  it('computes overview KPIs, dailySalesTrend, topSellingVariants, recentOrders, and lowStockItems', async () => {
    const today = new Date();
    const todayKey = today.toISOString().slice(0, 10);

    const prisma = {
      order: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              channel: SalesChannel.POS,
              grandTotal: 1000,
              discountAmount: 50,
              createdAt: today,
              items: [
                {
                  variantId: 'var-1',
                  productName: 'T-Shirt',
                  variantName: 'Size L',
                  sku: 'SKU-1',
                  quantity: 2,
                  unitCost: 300,
                  totalPrice: 1050,
                },
              ],
            },
            {
              channel: SalesChannel.ONLINE,
              grandTotal: 600,
              discountAmount: 0,
              createdAt: today,
              items: [
                {
                  variantId: 'var-1',
                  productName: 'T-Shirt',
                  variantName: 'Size L',
                  sku: 'SKU-1',
                  quantity: 1,
                  unitCost: 300,
                  totalPrice: 500,
                },
                {
                  variantId: 'var-2',
                  productName: 'Cap',
                  variantName: 'Black',
                  sku: 'SKU-2',
                  quantity: 1,
                  unitCost: 50,
                  totalPrice: 100,
                },
              ],
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 'ord-recent-1',
              invoiceNo: 'INV-202612-0002',
              channel: SalesChannel.ONLINE,
              status: OrderStatus.PENDING,
            },
          ]),
        count: vi.fn().mockResolvedValue(3),
      },
      customer: {
        aggregate: vi.fn().mockResolvedValue({
          _sum: { dueBalance: 450.5 },
        }),
      },
      branchInventory: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'inv-1', stockQty: 2, reservedQty: 0, lowStockAlert: 5 },
          { id: 'inv-2', stockQty: 15, reservedQty: 0, lowStockAlert: 5 },
        ]),
      },
    };

    const permissionsService = {
      hasAllPermissions: vi.fn().mockResolvedValue(true),
    };
    const service = new AnalyticsService(
      prisma as never,
      permissionsService as never,
    );
    const result = await service.getOverview(
      { range: '7d' },
      {
        id: 'user-admin',
        email: 'admin@cartsync.local',
        name: 'Owner',
        role: Role.SUPER_ADMIN,
        customRoleId: null,
        status: UserStatus.ACTIVE,
        mustChangePassword: false,
      },
    );

    expect(result.kpis).toEqual({
      combinedRevenue: 1600,
      posRevenue: 1000,
      onlineRevenue: 600,
      grossProfit: 650,
      totalOrdersCount: 2,
      posOrdersCount: 1,
      onlineOrdersCount: 1,
      pendingOnlineOrdersCount: 3,
      lowStockItemsCount: 1,
      totalCustomerDue: 450.5,
    });

    expect(result.dailySalesTrend).toHaveLength(7);
    expect(result.dailySalesTrend[6]).toEqual({
      date: todayKey,
      pos: 1000,
      online: 600,
    });

    expect(result.topSellingVariants).toEqual([
      {
        variantId: 'var-1',
        productName: 'T-Shirt',
        variantName: 'Size L',
        sku: 'SKU-1',
        unitsSold: 3,
        revenue: 1550,
      },
      {
        variantId: 'var-2',
        productName: 'Cap',
        variantName: 'Black',
        sku: 'SKU-2',
        unitsSold: 1,
        revenue: 100,
      },
    ]);

    expect(result.recentOrders).toHaveLength(1);
    expect(result.lowStockItems).toHaveLength(1);
    expect(result.lowStockItems[0].id).toBe('inv-1');
  });

  it('omits grossProfit from kpis when user lacks analytics.view_profit', async () => {
    const prisma = {
      order: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
      customer: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { dueBalance: 0 } }),
      },
      branchInventory: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const permissionsService = {
      hasAllPermissions: vi.fn().mockResolvedValue(false),
    };
    const service = new AnalyticsService(
      prisma as never,
      permissionsService as never,
    );

    const result = await service.getOverview(
      { range: '7d' },
      {
        id: 'user-salesman',
        email: 'salesman@cartsync.local',
        name: 'POS Cashier',
        role: Role.USER,
        customRoleId: 'role-salesman',
        status: UserStatus.ACTIVE,
        mustChangePassword: false,
      },
    );

    expect(result.kpis.grossProfit).toBeUndefined();
    expect('grossProfit' in result.kpis).toBe(false);
  });
});
