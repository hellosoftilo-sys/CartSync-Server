import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  NotificationChannel,
  OrderStatus,
  Role,
  UserStatus,
} from '@prisma/client';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { NotificationService } from '../../../core/modules/notifications/services/notification.service.js';
import {
  DeadStockScope,
  QueryDeadStockDto,
  QuickDiscountDto,
} from './dto/dead-stock.dto.js';

const DEFAULT_THRESHOLD_DAYS = 60;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_STORE_SETTINGS_ID = 'default';

const FULFILLED_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.COMPLETED,
  OrderStatus.DELIVERED,
  OrderStatus.SHIPPED,
  OrderStatus.EXCHANGED,
];

export interface DeadStockSummary {
  thresholdDays: number;
  totalUnsoldItems: number;
  totalBlockedUnits: number;
  totalBlockedCapital: number;
  potentialRetailValue: number;
}

export interface DeadStockItem {
  productId: string;
  productName: string;
  thumbnailUrl: string | null;
  categoryName: string | null;
  variantId?: string;
  variantName: string;
  sku: string;
  barcode: string;
  stockQty: number;
  costPrice: number;
  sellingPrice: number;
  discountPrice: number | null;
  blockedCapital: number;
  lastSoldAt: Date | null;
  daysUnsold: number;
}

export interface DeadStockReport {
  summary: DeadStockSummary;
  items: DeadStockItem[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface DeadStockAlertRunResult {
  triggered: boolean;
  reason?: string;
  thresholdDays: number;
  totalUnsoldItems: number;
  totalBlockedCapital: number;
  notificationsCreated: number;
}

@Injectable()
export class DeadStockService {
  private readonly logger = new Logger(DeadStockService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationService: NotificationService,
  ) {}

  private roundMoney(value: number): number {
    return Number(value.toFixed(2));
  }

  private computeDaysUnsold(
    now: Date,
    lastSoldAt: Date | null,
    createdAt: Date,
  ): number {
    const reference = lastSoldAt ?? createdAt;
    return Math.max(
      0,
      Math.floor((now.getTime() - reference.getTime()) / MS_PER_DAY),
    );
  }

  private async resolveThresholdDays(
    requestedDays?: number,
  ): Promise<30 | 60 | 90> {
    if (
      requestedDays === 30 ||
      requestedDays === 60 ||
      requestedDays === 90
    ) {
      return requestedDays;
    }

    const settings = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      select: { deadStockAlertDays: true },
    });

    const configured = settings?.deadStockAlertDays;
    if (configured === 30 || configured === 60 || configured === 90) {
      return configured;
    }
    return DEFAULT_THRESHOLD_DAYS;
  }

  async getDeadStock(query: QueryDeadStockDto): Promise<DeadStockReport> {
    const thresholdDays = await this.resolveThresholdDays(query.days);
    const scope: DeadStockScope = query.scope ?? 'VARIANT';
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const search = query.search?.trim();

    const now = new Date();
    const cutoffDate = new Date(now.getTime() - thresholdDays * MS_PER_DAY);

    const inventoryFilter = {
      stockQty: { gt: 0 },
      branch: {
        isActive: true,
        ...(query.branchId ? { id: query.branchId } : {}),
      },
    };

    const candidates = await this.prisma.productVariant.findMany({
      where: {
        ...(scope === 'VARIANT' ? { createdAt: { lte: cutoffDate } } : {}),
        product: {
          isActive: true,
          ...(query.categoryId ? { categoryId: query.categoryId } : {}),
        },
        inventories: {
          some: inventoryFilter,
        },
        ...(search
          ? {
              OR: [
                { sku: { contains: search, mode: 'insensitive' } },
                { barcode: { contains: search, mode: 'insensitive' } },
                {
                  product: {
                    name: { contains: search, mode: 'insensitive' },
                  },
                },
              ],
            }
          : {}),
      },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            thumbnailUrl: true,
            category: { select: { name: true } },
          },
        },
        inventories: {
          where: inventoryFilter,
          select: { stockQty: true },
        },
      },
    });

    if (candidates.length === 0) {
      return {
        summary: {
          thresholdDays,
          totalUnsoldItems: 0,
          totalBlockedUnits: 0,
          totalBlockedCapital: 0,
          potentialRetailValue: 0,
        },
        items: [],
        meta: {
          total: 0,
          page,
          limit,
          totalPages: 0,
        },
      };
    }

    const candidateIds = candidates.map((v) => v.id);

    const recentSales = await this.prisma.orderItem.groupBy({
      by: ['variantId'],
      where: {
        variantId: { in: candidateIds },
        order: {
          status: { in: FULFILLED_ORDER_STATUSES },
          createdAt: { gte: cutoffDate },
          ...(query.branchId ? { branchId: query.branchId } : {}),
        },
      },
    });

    const recentSoldIds = new Set(recentSales.map((s) => s.variantId));

    let deadVariants = candidates.filter(
      (v) => v.createdAt <= cutoffDate && !recentSoldIds.has(v.id),
    );

    if (scope === 'PRODUCT') {
      const variantsByProduct = new Map<string, typeof candidates>();
      for (const variant of candidates) {
        const list = variantsByProduct.get(variant.productId) ?? [];
        list.push(variant);
        variantsByProduct.set(variant.productId, list);
      }

      const deadProductIds = new Set<string>();
      for (const [productId, productVariants] of variantsByProduct.entries()) {
        const allVariantsDead = productVariants.every(
          (v) => v.createdAt <= cutoffDate && !recentSoldIds.has(v.id),
        );
        if (allVariantsDead) {
          deadProductIds.add(productId);
        }
      }

      deadVariants = deadVariants.filter((v) =>
        deadProductIds.has(v.productId),
      );
    }

    if (deadVariants.length === 0) {
      return {
        summary: {
          thresholdDays,
          totalUnsoldItems: 0,
          totalBlockedUnits: 0,
          totalBlockedCapital: 0,
          potentialRetailValue: 0,
        },
        items: [],
        meta: {
          total: 0,
          page,
          limit,
          totalPages: 0,
        },
      };
    }

    const deadVariantIds = deadVariants.map((v) => v.id);
    const pastOrderItems = await this.prisma.orderItem.findMany({
      where: {
        variantId: { in: deadVariantIds },
        order: {
          status: { in: FULFILLED_ORDER_STATUSES },
          ...(query.branchId ? { branchId: query.branchId } : {}),
        },
      },
      select: {
        variantId: true,
        order: { select: { createdAt: true } },
      },
      orderBy: { order: { createdAt: 'desc' } },
      distinct: ['variantId'],
    });

    const lastSoldMap = new Map<string, Date>();
    for (const row of pastOrderItems) {
      if (!lastSoldMap.has(row.variantId)) {
        lastSoldMap.set(row.variantId, row.order.createdAt);
      }
    }

    interface VariantWithMetrics {
      variant: (typeof deadVariants)[number];
      stockQty: number;
      costPrice: number;
      sellingPrice: number;
      discountPrice: number | null;
      blockedCapital: number;
      retailValue: number;
      lastSoldAt: Date | null;
      daysUnsold: number;
    }

    const variantMetrics: VariantWithMetrics[] = deadVariants.map((variant) => {
      const stockQty = variant.inventories.reduce(
        (sum, inv) => sum + inv.stockQty,
        0,
      );
      const costPrice = Number(variant.costPrice);
      const sellingPrice = Number(variant.sellingPrice);
      const discountPrice =
        variant.discountPrice !== null ? Number(variant.discountPrice) : null;
      const blockedCapital = this.roundMoney(stockQty * costPrice);
      const retailValue = this.roundMoney(stockQty * sellingPrice);
      const lastSoldAt = lastSoldMap.get(variant.id) ?? null;
      const daysUnsold = this.computeDaysUnsold(
        now,
        lastSoldAt,
        variant.createdAt,
      );

      return {
        variant,
        stockQty,
        costPrice,
        sellingPrice,
        discountPrice,
        blockedCapital,
        retailValue,
        lastSoldAt,
        daysUnsold,
      };
    });

    let allItems: DeadStockItem[];
    let totalBlockedUnits = 0;
    let totalBlockedCapital = 0;
    let potentialRetailValue = 0;

    if (scope === 'VARIANT') {
      allItems = variantMetrics.map((m) => {
        totalBlockedUnits += m.stockQty;
        totalBlockedCapital += m.blockedCapital;
        potentialRetailValue += m.retailValue;

        return {
          productId: m.variant.product.id,
          productName: m.variant.product.name,
          thumbnailUrl: m.variant.product.thumbnailUrl,
          categoryName: m.variant.product.category?.name ?? null,
          variantId: m.variant.id,
          variantName: m.variant.name,
          sku: m.variant.sku,
          barcode: m.variant.barcode,
          stockQty: m.stockQty,
          costPrice: m.costPrice,
          sellingPrice: m.sellingPrice,
          discountPrice: m.discountPrice,
          blockedCapital: m.blockedCapital,
          lastSoldAt: m.lastSoldAt,
          daysUnsold: m.daysUnsold,
        };
      });
    } else {
      const productGroups = new Map<string, VariantWithMetrics[]>();
      for (const m of variantMetrics) {
        const list = productGroups.get(m.variant.productId) ?? [];
        list.push(m);
        productGroups.set(m.variant.productId, list);
      }

      allItems = Array.from(productGroups.values()).map((group) => {
        const first = group[0];
        const stockQty = group.reduce((s, g) => s + g.stockQty, 0);
        const blockedCapital = this.roundMoney(
          group.reduce((s, g) => s + g.blockedCapital, 0),
        );
        const retailValue = this.roundMoney(
          group.reduce((s, g) => s + g.retailValue, 0),
        );

        const weightedCost =
          stockQty > 0 ? this.roundMoney(blockedCapital / stockQty) : 0;
        const weightedSelling =
          stockQty > 0 ? this.roundMoney(retailValue / stockQty) : 0;

        let latestSoldAt: Date | null = null;
        let earliestCreatedAt = first.variant.createdAt;
        for (const g of group) {
          if (
            g.lastSoldAt &&
            (!latestSoldAt || g.lastSoldAt > latestSoldAt)
          ) {
            latestSoldAt = g.lastSoldAt;
          }
          if (g.variant.createdAt < earliestCreatedAt) {
            earliestCreatedAt = g.variant.createdAt;
          }
        }

        const daysUnsold = this.computeDaysUnsold(
          now,
          latestSoldAt,
          earliestCreatedAt,
        );

        totalBlockedUnits += stockQty;
        totalBlockedCapital += blockedCapital;
        potentialRetailValue += retailValue;

        return {
          productId: first.variant.product.id,
          productName: first.variant.product.name,
          thumbnailUrl: first.variant.product.thumbnailUrl,
          categoryName: first.variant.product.category?.name ?? null,
          variantName:
            group.length === 1
              ? first.variant.name
              : `${group.length} variants`,
          sku: first.variant.sku,
          barcode: first.variant.barcode,
          stockQty,
          costPrice: weightedCost,
          sellingPrice: weightedSelling,
          discountPrice: group.length === 1 ? first.discountPrice : null,
          blockedCapital,
          lastSoldAt: latestSoldAt,
          daysUnsold,
        };
      });
    }

    allItems.sort((a, b) => b.blockedCapital - a.blockedCapital);

    const total = allItems.length;
    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
    const start = (page - 1) * limit;
    const items = allItems.slice(start, start + limit);

    return {
      summary: {
        thresholdDays,
        totalUnsoldItems: total,
        totalBlockedUnits,
        totalBlockedCapital: this.roundMoney(totalBlockedCapital),
        potentialRetailValue: this.roundMoney(potentialRetailValue),
      },
      items,
      meta: {
        total,
        page,
        limit,
        totalPages,
      },
    };
  }

  async applyQuickDiscount(variantId: string, dto: QuickDiscountDto) {
    const variant = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
      select: {
        id: true,
        productId: true,
        name: true,
        sku: true,
        sellingPrice: true,
        discountPrice: true,
      },
    });

    if (!variant) {
      throw new NotFoundException(`Product variant "${variantId}" not found`);
    }

    const sellingPrice = Number(variant.sellingPrice);
    let nextDiscountPrice: number | null;

    if (dto.discountPercent !== undefined) {
      nextDiscountPrice = Math.round(
        sellingPrice * (1 - dto.discountPercent / 100),
      );
    } else if (dto.discountPrice !== undefined) {
      nextDiscountPrice = dto.discountPrice;
    } else {
      throw new BadRequestException(
        'Either discountPrice or discountPercent must be provided',
      );
    }

    if (
      nextDiscountPrice !== null &&
      (nextDiscountPrice <= 0 || nextDiscountPrice >= sellingPrice)
    ) {
      throw new BadRequestException(
        `discountPrice (${nextDiscountPrice}) must be greater than 0 and less than sellingPrice (${sellingPrice})`,
      );
    }

    const updated = await this.prisma.productVariant.update({
      where: { id: variantId },
      data: { discountPrice: nextDiscountPrice },
      select: {
        id: true,
        productId: true,
        name: true,
        sku: true,
        sellingPrice: true,
        discountPrice: true,
      },
    });

    return {
      id: updated.id,
      productId: updated.productId,
      name: updated.name,
      sku: updated.sku,
      sellingPrice: Number(updated.sellingPrice),
      discountPrice:
        updated.discountPrice !== null ? Number(updated.discountPrice) : null,
    };
  }

  @Cron('0 9 * * *', {
    name: 'daily-dead-stock-alert',
    timeZone: 'Asia/Dhaka',
  })
  async handleDailyDeadStockCron(): Promise<void> {
    await this.runDeadStockAlertCheck({ force: false });
  }

  async runDeadStockAlertCheck(options?: {
    force?: boolean;
  }): Promise<DeadStockAlertRunResult> {
    const force = options?.force ?? false;

    const settings = await this.prisma.storeSettings.findUnique({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      select: {
        deadStockAlertDays: true,
        deadStockAlertEnabled: true,
        lastDeadStockAlertAt: true,
      },
    });

    const enabled = settings?.deadStockAlertEnabled ?? true;
    const thresholdDays: 30 | 60 | 90 =
      settings?.deadStockAlertDays === 30 ||
      settings?.deadStockAlertDays === 60 ||
      settings?.deadStockAlertDays === 90
        ? settings.deadStockAlertDays
        : DEFAULT_THRESHOLD_DAYS;

    if (!force && !enabled) {
      return {
        triggered: false,
        reason: 'Dead-stock alerts are disabled in store settings',
        thresholdDays,
        totalUnsoldItems: 0,
        totalBlockedCapital: 0,
        notificationsCreated: 0,
      };
    }

    const now = new Date();
    if (!force && settings?.lastDeadStockAlertAt) {
      const elapsedMs =
        now.getTime() - settings.lastDeadStockAlertAt.getTime();
      if (elapsedMs < MS_PER_DAY) {
        return {
          triggered: false,
          reason: 'Alert already sent within the last 24 hours',
          thresholdDays,
          totalUnsoldItems: 0,
          totalBlockedCapital: 0,
          notificationsCreated: 0,
        };
      }
    }

    const report = await this.getDeadStock({
      days: thresholdDays,
      scope: 'VARIANT',
      page: 1,
      limit: 1,
    });

    const { totalUnsoldItems, totalBlockedCapital } = report.summary;

    if (totalUnsoldItems === 0) {
      return {
        triggered: false,
        reason: `No unsold items found for ${thresholdDays}-day window`,
        thresholdDays,
        totalUnsoldItems: 0,
        totalBlockedCapital: 0,
        notificationsCreated: 0,
      };
    }

    const admins = await this.prisma.user.findMany({
      where: {
        role: { in: [Role.SUPER_ADMIN, Role.ADMIN] },
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });

    let notificationsCreated = 0;
    if (admins.length > 0) {
      const formattedCapital =
        Math.round(totalBlockedCapital).toLocaleString('en-IN');
      const itemLabel = totalUnsoldItems === 1 ? 'item has' : 'items have';
      const message = `${totalUnsoldItems} ${itemLabel} had 0 sales in the last ${thresholdDays} days (৳${formattedCapital} blocked capital). Review clearance options.`;

      const dispatchResult = await this.notificationService.dispatch({
        userIds: admins.map((a) => a.id),
        title: 'Dead-Stock Inventory Alert',
        message,
        type: 'WARNING',
        link: '/inventory/dead-stock',
        channels: [NotificationChannel.IN_APP],
        metadata: {
          thresholdDays,
          totalUnsoldItems,
          totalBlockedCapital,
        },
      });
      notificationsCreated = dispatchResult.inAppCreated;
    }

    await this.prisma.storeSettings.upsert({
      where: { id: DEFAULT_STORE_SETTINGS_ID },
      create: {
        id: DEFAULT_STORE_SETTINGS_ID,
        deadStockAlertDays: thresholdDays,
        deadStockAlertEnabled: enabled,
        lastDeadStockAlertAt: now,
      },
      update: {
        lastDeadStockAlertAt: now,
      },
    });

    this.logger.log(
      `Dead-stock alert triggered: ${totalUnsoldItems} items, ৳${totalBlockedCapital} blocked capital, ${notificationsCreated} notifications created`,
    );

    return {
      triggered: true,
      thresholdDays,
      totalUnsoldItems,
      totalBlockedCapital,
      notificationsCreated,
    };
  }
}
