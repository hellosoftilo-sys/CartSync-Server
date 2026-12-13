import { Injectable } from '@nestjs/common';
import { OrderStatus, Prisma, Role, SalesChannel } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/common/decorators/index.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { PermissionsService } from '../../../core/modules/permissions/permissions.service.js';
import {
  AnalyticsRange,
  QueryAnalyticsOverviewDto,
} from './dto/analytics.dto.js';

export interface DailySalesPoint {
  date: string;
  pos: number;
  online: number;
}

export interface TopSellingVariant {
  variantId: string;
  productName: string;
  variantName: string;
  sku: string;
  unitsSold: number;
  revenue: number;
}

const EXCLUDED_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.CANCELLED,
  OrderStatus.RETURNED,
];

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissionsService: PermissionsService,
  ) {}

  private roundMoney(value: number): number {
    return Number(value.toFixed(2));
  }

  private toUtcDateKey(date: Date): string {
    return date.toISOString().slice(0, 10);
  }

  private resolveDateRange(range: AnalyticsRange): {
    startDate: Date;
    dateKeys: string[];
  } {
    const days = range === 'today' ? 1 : range === '30d' ? 30 : 7;
    const now = new Date();
    const todayUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );

    const startDate = new Date(todayUtc);
    startDate.setUTCDate(todayUtc.getUTCDate() - (days - 1));

    const dateKeys: string[] = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(startDate);
      d.setUTCDate(startDate.getUTCDate() + i);
      dateKeys.push(this.toUtcDateKey(d));
    }

    return { startDate, dateKeys };
  }

  async getOverview(
    query: QueryAnalyticsOverviewDto,
    user?: AuthenticatedUser,
  ) {
    const canViewProfit = user
      ? user.role === Role.SUPER_ADMIN ||
        (await this.permissionsService.hasAllPermissions(user.id, [
          'analytics.view_profit',
        ]))
      : false;
    const canViewCost = user
      ? user.role === Role.SUPER_ADMIN ||
        (await this.permissionsService.hasAllPermissions(user.id, [
          'products.view_cost',
        ]))
      : false;

    const range: AnalyticsRange = query.range ?? '7d';
    const { branchId } = query;
    const { startDate, dateKeys } = this.resolveDateRange(range);

    const activeOrdersWhere: Prisma.OrderWhereInput = {
      createdAt: { gte: startDate },
      status: { notIn: EXCLUDED_ORDER_STATUSES },
      ...(branchId ? { branchId } : {}),
    };

    const branchFilter: Prisma.OrderWhereInput = branchId ? { branchId } : {};

    const [
      orders,
      pendingOnlineOrdersCount,
      customerDueAgg,
      recentOrders,
      inventoryRows,
    ] = await Promise.all([
      this.prisma.order.findMany({
        where: activeOrdersWhere,
        select: {
          channel: true,
          grandTotal: true,
          discountAmount: true,
          createdAt: true,
          items: {
            select: {
              variantId: true,
              productName: true,
              variantName: true,
              sku: true,
              quantity: true,
              unitCost: true,
              totalPrice: true,
            },
          },
        },
      }),
      this.prisma.order.count({
        where: {
          ...branchFilter,
          channel: SalesChannel.ONLINE,
          status: OrderStatus.PENDING,
        },
      }),
      this.prisma.customer.aggregate({
        _sum: { dueBalance: true },
      }),
      this.prisma.order.findMany({
        where: branchFilter,
        take: 10,
        orderBy: { createdAt: 'desc' },
        include: {
          branch: { select: { id: true, name: true, code: true } },
          customer: { select: { id: true, name: true, phone: true } },
          _count: { select: { items: true } },
        },
      }),
      this.prisma.branchInventory.findMany({
        where: branchId ? { branchId } : {},
        include: {
          branch: { select: { id: true, name: true, code: true, type: true } },
          variant: {
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  thumbnailUrl: true,
                },
              },
            },
          },
        },
        orderBy: { stockQty: 'asc' },
      }),
    ]);

    let posRevenue = 0;
    let onlineRevenue = 0;
    let grossProfit = 0;
    let posOrdersCount = 0;
    let onlineOrdersCount = 0;

    const trendMap = new Map<string, DailySalesPoint>(
      dateKeys.map((date) => [date, { date, pos: 0, online: 0 }]),
    );

    const variantAgg = new Map<string, TopSellingVariant>();

    for (const order of orders) {
      const total = Number(order.grandTotal);
      const dateKey = this.toUtcDateKey(order.createdAt);
      const trendPoint = trendMap.get(dateKey);

      if (order.channel === SalesChannel.POS) {
        posRevenue += total;
        posOrdersCount += 1;
        if (trendPoint) {
          trendPoint.pos = this.roundMoney(trendPoint.pos + total);
        }
      } else {
        onlineRevenue += total;
        onlineOrdersCount += 1;
        if (trendPoint) {
          trendPoint.online = this.roundMoney(trendPoint.online + total);
        }
      }

      let orderItemsRevenue = 0;
      let orderItemsCost = 0;

      for (const item of order.items) {
        const itemRevenue = Number(item.totalPrice);
        const itemCost = Number(item.unitCost) * item.quantity;
        orderItemsRevenue += itemRevenue;
        orderItemsCost += itemCost;

        const existing = variantAgg.get(item.variantId);
        if (existing) {
          existing.unitsSold += item.quantity;
          existing.revenue = this.roundMoney(existing.revenue + itemRevenue);
        } else {
          variantAgg.set(item.variantId, {
            variantId: item.variantId,
            productName: item.productName,
            variantName: item.variantName,
            sku: item.sku,
            unitsSold: item.quantity,
            revenue: this.roundMoney(itemRevenue),
          });
        }
      }

      grossProfit +=
        orderItemsRevenue - orderItemsCost - Number(order.discountAmount);
    }

    const lowStockAll = inventoryRows.filter(
      (row) => row.stockQty <= row.lowStockAlert,
    );

    const topSellingVariants = [...variantAgg.values()]
      .sort((a, b) => b.unitsSold - a.unitsSold || b.revenue - a.revenue)
      .slice(0, 10);

    const lowStockItems = lowStockAll.slice(0, 10).map((row) => {
      if (canViewCost || !row.variant) return row;
      const sanitizedVariant = { ...row.variant } as { costPrice?: unknown };
      delete sanitizedVariant.costPrice;
      return { ...row, variant: sanitizedVariant };
    });

    return {
      kpis: {
        combinedRevenue: this.roundMoney(posRevenue + onlineRevenue),
        posRevenue: this.roundMoney(posRevenue),
        onlineRevenue: this.roundMoney(onlineRevenue),
        ...(canViewProfit ? { grossProfit: this.roundMoney(grossProfit) } : {}),
        totalOrdersCount: posOrdersCount + onlineOrdersCount,
        posOrdersCount,
        onlineOrdersCount,
        pendingOnlineOrdersCount,
        lowStockItemsCount: lowStockAll.length,
        totalCustomerDue: this.roundMoney(
          Number(customerDueAgg._sum.dueBalance ?? 0),
        ),
      },
      dailySalesTrend: [...trendMap.values()],
      topSellingVariants,
      recentOrders,
      lowStockItems,
    };
  }
}
