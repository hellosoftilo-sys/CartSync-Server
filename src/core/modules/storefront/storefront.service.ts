import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  SalesChannel,
  StockMovementType,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service.js';
import { LoyaltyService } from '../loyalty/loyalty.service.js';
import { MarketingService } from '../marketing/marketing.service.js';
import {
  StorefrontCheckoutDto,
  StorefrontPaymentMethod,
  StorefrontProductsQueryDto,
  StorefrontTrackOrderQueryDto,
} from './dto/storefront.dto.js';

const CACHE_TTL_MS = 30_000;
const DEFAULT_INSIDE_DHAKA_CHARGE = 70;
const DEFAULT_OUTSIDE_DHAKA_CHARGE = 130;

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

const STOREFRONT_PRODUCT_INCLUDE = {
  category: { select: { id: true, name: true, slug: true } },
  brand: { select: { id: true, name: true, slug: true, logoUrl: true } },
  variants: {
    orderBy: { createdAt: 'asc' as const },
    include: {
      inventories: {
        where: {
          branch: { isActive: true, isOnlineFulfillment: true },
        },
        select: { stockQty: true, reservedQty: true },
      },
    },
  },
} satisfies Prisma.ProductInclude;

type StorefrontProductRecord = Prisma.ProductGetPayload<{
  include: typeof STOREFRONT_PRODUCT_INCLUDE;
}>;

export interface StorefrontVariantView {
  id: string;
  name: string;
  sku: string;
  size: string | null;
  color: string | null;
  sellingPrice: number;
  discountPrice: number | null;
  availableStock: number;
  stockQty: number;
  inStock: boolean;
}

export interface StorefrontProductView {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  thumbnailUrl: string | null;
  images: string[];
  category: { id: string; name: string; slug: string } | null;
  brand: {
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
  } | null;
  sellingPrice: number;
  discountPrice: number | null;
  totalStock: number;
  inStock: boolean;
  variants: StorefrontVariantView[];
  createdAt: Date;
}

@Injectable()
export class StorefrontService {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly marketingService?: MarketingService,
    @Optional() private readonly loyaltyService?: LoyaltyService,
  ) {}

  async getBanner() {
    if (!this.marketingService) {
      throw new BadRequestException('Marketing service is unavailable');
    }
    return this.marketingService.getPublicBanner();
  }

  private roundMoney(value: number): number {
    return Number(value.toFixed(2));
  }

  private async getCached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const existing = this.cache.get(key);
    if (existing && existing.expiresAt > now) {
      return existing.value as T;
    }

    const value = await loader();
    this.cache.set(key, { value, expiresAt: now + CACHE_TTL_MS });
    return value;
  }

  clearCatalogCache(): void {
    this.cache.clear();
  }

  private extractAttribute(attributes: unknown, key: string): string | null {
    if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) {
      return null;
    }
    const raw = (attributes as Record<string, unknown>)[key];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
    if (typeof raw === 'number') {
      return String(raw);
    }
    return null;
  }

  private computeAvailableStock(
    inventories: Array<{ stockQty: number; reservedQty: number }>,
  ): number {
    return inventories.reduce(
      (sum, inv) => sum + Math.max(0, inv.stockQty - inv.reservedQty),
      0,
    );
  }

  private mapProduct(product: StorefrontProductRecord): StorefrontProductView {
    const imageSet = new Set<string>();
    if (product.thumbnailUrl) {
      imageSet.add(product.thumbnailUrl);
    }
    for (const url of product.galleryUrls ?? []) {
      if (url) imageSet.add(url);
    }

    const variants: StorefrontVariantView[] = product.variants.map((v) => {
      const availableStock = this.computeAvailableStock(v.inventories ?? []);
      return {
        id: v.id,
        name: v.name,
        sku: v.sku,
        size: this.extractAttribute(v.attributes, 'size'),
        color: this.extractAttribute(v.attributes, 'color'),
        sellingPrice: Number(v.sellingPrice),
        discountPrice: v.discountPrice != null ? Number(v.discountPrice) : null,
        availableStock,
        stockQty: availableStock,
        inStock: availableStock > 0,
      };
    });

    const sellingPrices = variants.map((v) => v.sellingPrice);
    const discountPrices = variants
      .map((v) => v.discountPrice)
      .filter((p): p is number => p !== null);
    const totalStock = variants.reduce((sum, v) => sum + v.availableStock, 0);

    return {
      id: product.id,
      name: product.name,
      slug: product.slug,
      description: product.description ?? null,
      thumbnailUrl: product.thumbnailUrl ?? null,
      images: [...imageSet],
      category: product.category ?? null,
      brand: product.brand ?? null,
      sellingPrice: sellingPrices.length > 0 ? Math.min(...sellingPrices) : 0,
      discountPrice:
        discountPrices.length > 0 ? Math.min(...discountPrices) : null,
      totalStock,
      inStock: totalStock > 0,
      variants,
      createdAt: product.createdAt,
    };
  }

  async getHome(includeOutOfStock = false) {
    const cacheKey = `storefront:home:${includeOutOfStock ? 'all' : 'in_stock'}`;
    return this.getCached(cacheKey, async () => {
      const inStockVariantWhere: Prisma.ProductVariantWhereInput = {
        inventories: {
          some: {
            stockQty: { gt: 0 },
            branch: { isActive: true, isOnlineFulfillment: true },
          },
        },
      };
      const productVisibilityWhere: Prisma.ProductWhereInput = includeOutOfStock
        ? { isActive: true, isOnlineVisible: true }
        : {
            isActive: true,
            isOnlineVisible: true,
            variants: { some: inStockVariantWhere },
          };

      const [storeSettings, primaryBranch, categories, featuredRaw, dealsRaw] =
        await Promise.all([
          this.prisma.storeSettings.findUnique({
            where: { id: 'default' },
            select: { storeName: true, storeLogoUrl: true },
          }),
          this.prisma.branch.findFirst({
            where: { isActive: true, isOnlineFulfillment: true },
            orderBy: { createdAt: 'asc' },
            select: { phone: true },
          }),
          this.prisma.category.findMany({
            where: { isActive: true },
            orderBy: { name: 'asc' },
            include: {
              _count: {
                select: {
                  products: {
                    where: productVisibilityWhere,
                  },
                },
              },
            },
          }),
          this.prisma.product.findMany({
            where: productVisibilityWhere,
            orderBy: { createdAt: 'desc' },
            take: includeOutOfStock ? 12 : undefined,
            include: STOREFRONT_PRODUCT_INCLUDE,
          }),
          this.prisma.product.findMany({
            where: {
              isActive: true,
              isOnlineVisible: true,
              variants: {
                some: includeOutOfStock
                  ? { discountPrice: { not: null } }
                  : {
                      discountPrice: { not: null },
                      ...inStockVariantWhere,
                    },
              },
            },
            orderBy: { updatedAt: 'desc' },
            take: includeOutOfStock ? 12 : undefined,
            include: STOREFRONT_PRODUCT_INCLUDE,
          }),
        ]);

      const featuredProducts = featuredRaw
        .map((p) => this.mapProduct(p))
        .filter((p) => includeOutOfStock || p.totalStock > 0)
        .slice(0, 12);
      const deals = dealsRaw
        .map((p) => this.mapProduct(p))
        .filter((p) => includeOutOfStock || p.totalStock > 0)
        .slice(0, 12);

      return {
        storeIdentity: {
          storeName: storeSettings?.storeName ?? 'CartSync Store',
          logoUrl: storeSettings?.storeLogoUrl ?? null,
          phone: primaryBranch?.phone ?? null,
          currency: 'BDT' as const,
        },
        categories: categories.map((cat) => ({
          id: cat.id,
          name: cat.name,
          slug: cat.slug,
          parentId: cat.parentId,
          productCount: cat._count.products,
        })),
        featuredProducts,
        deals,
      };
    });
  }

  async getProducts(query: StorefrontProductsQueryDto) {
    const cacheKey = `storefront:products:${JSON.stringify(query)}`;
    return this.getCached(cacheKey, async () => {
      const where: Prisma.ProductWhereInput = {
        isActive: true,
        isOnlineVisible: true,
      };

      if (query.categoryId) {
        where.categoryId = query.categoryId;
      }
      if (query.categorySlug) {
        where.category = {
          slug: query.categorySlug.trim(),
          isActive: true,
        };
      }
      if (query.brandId) {
        where.brandId = query.brandId;
      }
      if (query.search?.trim()) {
        const search = query.search.trim();
        where.OR = [
          { name: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { slug: { contains: search, mode: 'insensitive' } },
          {
            variants: {
              some: { sku: { contains: search, mode: 'insensitive' } },
            },
          },
        ];
      }

      const rawProducts = await this.prisma.product.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: STOREFRONT_PRODUCT_INCLUDE,
      });

      const sizeFilter = query.size?.trim().toLowerCase();
      const colorFilter = query.color?.trim().toLowerCase();
      const includeOutOfStock = Boolean(query.includeOutOfStock);

      const mapped = rawProducts
        .map((p) => this.mapProduct(p))
        .filter((product) => {
          if (!includeOutOfStock && product.totalStock <= 0) {
            return false;
          }

          if (
            !sizeFilter &&
            !colorFilter &&
            query.minPrice === undefined &&
            query.maxPrice === undefined
          ) {
            return true;
          }

          return product.variants.some((variant) => {
            if (!includeOutOfStock && variant.availableStock <= 0) {
              return false;
            }
            if (
              sizeFilter &&
              (variant.size ?? '').toLowerCase() !== sizeFilter
            ) {
              return false;
            }
            if (
              colorFilter &&
              (variant.color ?? '').toLowerCase() !== colorFilter
            ) {
              return false;
            }
            const effectivePrice =
              variant.discountPrice ?? variant.sellingPrice;
            if (
              query.minPrice !== undefined &&
              effectivePrice < query.minPrice
            ) {
              return false;
            }
            if (
              query.maxPrice !== undefined &&
              effectivePrice > query.maxPrice
            ) {
              return false;
            }
            return true;
          });
        });

      if (query.sort === 'price_asc') {
        mapped.sort(
          (a, b) =>
            (a.discountPrice ?? a.sellingPrice) -
            (b.discountPrice ?? b.sellingPrice),
        );
      } else if (query.sort === 'price_desc') {
        mapped.sort(
          (a, b) =>
            (b.discountPrice ?? b.sellingPrice) -
            (a.discountPrice ?? a.sellingPrice),
        );
      } else {
        mapped.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      }

      const page = query.page ?? 1;
      const limit = query.limit ?? 20;
      const total = mapped.length;
      const start = (page - 1) * limit;
      const data = mapped.slice(start, start + limit);

      return {
        data,
        meta: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      };
    });
  }

  async getProductBySlugOrId(slugOrId: string) {
    const key = slugOrId.trim();
    return this.getCached(`storefront:product:${key}`, async () => {
      const product = await this.prisma.product.findFirst({
        where: {
          isActive: true,
          isOnlineVisible: true,
          OR: [{ slug: key }, { id: key }],
        },
        include: STOREFRONT_PRODUCT_INCLUDE,
      });

      if (!product) {
        throw new NotFoundException(`Product "${key}" not found`);
      }

      const relatedRaw = product.categoryId
        ? await this.prisma.product.findMany({
            where: {
              categoryId: product.categoryId,
              id: { not: product.id },
              isActive: true,
              isOnlineVisible: true,
            },
            orderBy: { createdAt: 'desc' },
            take: 12,
            include: STOREFRONT_PRODUCT_INCLUDE,
          })
        : [];

      return {
        ...this.mapProduct(product),
        relatedProducts: relatedRaw
          .map((p) => this.mapProduct(p))
          .filter((p) => p.totalStock > 0)
          .slice(0, 4),
      };
    });
  }

  private async generateInvoiceNo(
    tx: Prisma.TransactionClient,
  ): Promise<string> {
    const now = new Date();
    const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const prefix = `INV-${ym}-`;

    const latest = await tx.order.findFirst({
      where: { invoiceNo: { startsWith: prefix } },
      orderBy: { invoiceNo: 'desc' },
      select: { invoiceNo: true },
    });

    const lastSeq = latest
      ? Number.parseInt(latest.invoiceNo.slice(prefix.length), 10) || 0
      : 0;
    const nextSeq = String(lastSeq + 1).padStart(4, '0');
    return `${prefix}${nextSeq}`;
  }

  private mapPaymentMethod(method: StorefrontPaymentMethod): PaymentMethod {
    switch (method) {
      case 'COD':
        return PaymentMethod.COD;
      case 'BKASH':
        return PaymentMethod.BKASH;
      case 'ONLINE':
        return PaymentMethod.CARD;
    }
  }

  private resolveDeliveryCharge(
    deliveryZone: 'INSIDE_DHAKA' | 'OUTSIDE_DHAKA',
    storeSettings: Record<string, unknown> | null,
  ): number {
    const inside =
      typeof storeSettings?.deliveryChargeInsideDhaka === 'number'
        ? storeSettings.deliveryChargeInsideDhaka
        : DEFAULT_INSIDE_DHAKA_CHARGE;
    const outside =
      typeof storeSettings?.deliveryChargeOutsideDhaka === 'number'
        ? storeSettings.deliveryChargeOutsideDhaka
        : DEFAULT_OUTSIDE_DHAKA_CHARGE;

    return deliveryZone === 'INSIDE_DHAKA' ? inside : outside;
  }

  async checkout(dto: StorefrontCheckoutDto) {
    const result = await this.prisma.$transaction(
      async (tx) => {
        const aggregatedQty = new Map<string, number>();
        for (const item of dto.items) {
          aggregatedQty.set(
            item.variantId,
            (aggregatedQty.get(item.variantId) ?? 0) + item.quantity,
          );
        }
        const variantIds = [...aggregatedQty.keys()];

        const [variants, candidateBranches, storeSettings] = await Promise.all([
          tx.productVariant.findMany({
            where: { id: { in: variantIds } },
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  isActive: true,
                  isOnlineVisible: true,
                },
              },
            },
          }),
          tx.branch.findMany({
            where: { isActive: true, isOnlineFulfillment: true },
            include: {
              inventories: {
                where: { variantId: { in: variantIds } },
              },
            },
            orderBy: { createdAt: 'asc' },
          }),
          tx.storeSettings.findUnique({
            where: { id: 'default' },
          }),
        ]);

        const variantMap = new Map(variants.map((v) => [v.id, v]));
        let subtotal = 0;
        const preparedItems: Prisma.OrderItemCreateWithoutOrderInput[] = [];

        for (const [variantId, quantity] of aggregatedQty.entries()) {
          const variant = variantMap.get(variantId);
          if (
            !variant ||
            !variant.product.isActive ||
            !variant.product.isOnlineVisible
          ) {
            throw new NotFoundException(
              `Active online product variant "${variantId}" not found`,
            );
          }

          const unitPrice = Number(
            variant.discountPrice ?? variant.sellingPrice,
          );
          const lineTotal = this.roundMoney(unitPrice * quantity);
          subtotal = this.roundMoney(subtotal + lineTotal);

          preparedItems.push({
            variant: { connect: { id: variant.id } },
            productName: variant.product.name,
            variantName: variant.name,
            sku: variant.sku,
            quantity,
            unitCost: Number(variant.costPrice),
            unitPrice,
            discount: 0,
            totalPrice: lineTotal,
          });
        }

        if (candidateBranches.length === 0) {
          throw new BadRequestException(
            'No active online fulfillment branch is currently available',
          );
        }

        let selectedBranchId: string | null = null;
        for (const branch of candidateBranches) {
          const invMap = new Map(
            branch.inventories.map((inv) => [
              inv.variantId,
              inv.stockQty - inv.reservedQty,
            ]),
          );
          const canFulfill = [...aggregatedQty.entries()].every(
            ([variantId, qty]) => (invMap.get(variantId) ?? 0) >= qty,
          );
          if (canFulfill) {
            selectedBranchId = branch.id;
            break;
          }
        }

        if (!selectedBranchId) {
          for (const [variantId, qty] of aggregatedQty.entries()) {
            const variant = variantMap.get(variantId)!;
            const maxAvailable = Math.max(
              0,
              ...candidateBranches.map((branch) => {
                const inv = branch.inventories.find(
                  (i) => i.variantId === variantId,
                );
                return inv ? inv.stockQty - inv.reservedQty : 0;
              }),
            );
            if (maxAvailable < qty) {
              throw new BadRequestException(
                `Insufficient stock for "${variant.product.name}" (${variant.name}). Available: ${maxAvailable}, requested: ${qty}`,
              );
            }
          }
          throw new BadRequestException(
            'No single online fulfillment branch has sufficient stock for all requested items',
          );
        }

        const phone = dto.customerPhone.trim();
        const customer = await tx.customer.upsert({
          where: { phone },
          create: {
            name: dto.customerName.trim(),
            phone,
            email: dto.customerEmail?.trim().toLowerCase(),
            address: dto.shippingAddress.trim(),
          },
          update: {},
        });

        const invoiceNo = await this.generateInvoiceNo(tx);

        for (const [variantId, quantity] of aggregatedQty.entries()) {
          const variant = variantMap.get(variantId)!;

          if (
            typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function'
          ) {
            const affected = await tx.$executeRaw`
              UPDATE "branch_inventories"
              SET "reservedQty" = "reservedQty" + ${quantity}, "updatedAt" = NOW()
              WHERE "branchId" = ${selectedBranchId}
                AND "variantId" = ${variantId}
                AND ("stockQty" - "reservedQty") >= ${quantity}
            `;
            if (!affected || Number(affected) === 0) {
              throw new BadRequestException(
                `Insufficient stock for "${variant.product.name}" (${variant.name}) — another customer just purchased the remaining units`,
              );
            }
            const updatedInv = await tx.branchInventory.findUnique({
              where: {
                branchId_variantId: {
                  branchId: selectedBranchId,
                  variantId,
                },
              },
              select: { stockQty: true },
            });
            await tx.stockLedger.create({
              data: {
                branchId: selectedBranchId,
                variantId,
                type: StockMovementType.ONLINE_RESERVE,
                quantity: -quantity,
                balanceAfter: updatedInv?.stockQty ?? 0,
                referenceId: invoiceNo,
                note: `Online storefront order ${invoiceNo} reserved`,
              },
            });
          } else {
            const inv = await tx.branchInventory.findUnique({
              where: {
                branchId_variantId: {
                  branchId: selectedBranchId,
                  variantId,
                },
              },
            });
            const available = inv ? inv.stockQty - inv.reservedQty : 0;
            if (!inv || available < quantity) {
              throw new BadRequestException(
                `Insufficient stock for "${variant.product.name}" (${variant.name}). Available: ${Math.max(0, available)}, requested: ${quantity}`,
              );
            }
            const updatedInv = await tx.branchInventory.update({
              where: { id: inv.id },
              data: { reservedQty: inv.reservedQty + quantity },
            });
            await tx.stockLedger.create({
              data: {
                branchId: selectedBranchId,
                variantId,
                type: StockMovementType.ONLINE_RESERVE,
                quantity: -quantity,
                balanceAfter: updatedInv.stockQty,
                referenceId: invoiceNo,
                note: `Online storefront order ${invoiceNo} reserved`,
              },
            });
          }
        }

        const deliveryCharge = this.resolveDeliveryCharge(
          dto.deliveryZone,
          storeSettings as Record<string, unknown> | null,
        );

        let baseDiscountAmount = 0;
        let appliedCouponCode: string | null = null;
        if (dto.couponCode?.trim()) {
          if (!this.marketingService) {
            throw new BadRequestException('Coupon redemption is unavailable');
          }
          const redeemed = await this.marketingService.redeemCouponInTx(
            tx,
            dto.couponCode,
            subtotal,
          );
          baseDiscountAmount = redeemed.discountAmount;
          appliedCouponCode = redeemed.code;
        }

        const retentionPlan = this.loyaltyService
          ? await this.loyaltyService.prepareCheckoutRetentionInTx(tx, {
              customer,
              subtotal,
              baseDiscountAmount,
              redeemPoints: dto.redeemPoints,
              referralCode: dto.referralCode,
            })
          : null;

        const loyaltyDiscount = retentionPlan?.loyaltyDiscount ?? 0;
        const referralDiscount = retentionPlan?.referralDiscount ?? 0;
        const discountAmount = this.roundMoney(
          baseDiscountAmount + loyaltyDiscount + referralDiscount,
        );

        const grandTotal = this.roundMoney(
          Math.max(0, subtotal - discountAmount) + deliveryCharge,
        );
        const paymentMethod = this.mapPaymentMethod(dto.paymentMethod);

        const order = await tx.order.create({
          data: {
            invoiceNo,
            channel: SalesChannel.ONLINE,
            status: OrderStatus.PENDING,
            branchId: selectedBranchId,
            customerId: customer.id,
            subtotal,
            discountAmount,
            taxAmount: 0,
            deliveryCharge,
            grandTotal,
            paidAmount: 0,
            changeAmount: 0,
            dueAmount: grandTotal,
            paymentMethod,
            paymentStatus: PaymentStatus.UNPAID,
            couponCode: appliedCouponCode,
            pointsEarned: retentionPlan?.pointsEarned ?? 0,
            pointsRedeemed: retentionPlan?.pointsRedeemed ?? 0,
            loyaltyDiscount,
            nextVisitVoucherCode: retentionPlan?.nextVisitVoucherCode ?? null,
            nextVisitVoucherExpiry:
              retentionPlan?.nextVisitVoucherExpiry ?? null,
            shippingInfo: {
              recipientName: dto.customerName.trim(),
              phone,
              address: dto.shippingAddress.trim(),
              deliveryZone: dto.deliveryZone,
              requestedPaymentMethod: dto.paymentMethod,
              courierNote: dto.notes?.trim() || null,
            } as Prisma.InputJsonValue,
            note: dto.notes?.trim() || null,
            items: { create: preparedItems },
          },
          include: {
            branch: { select: { id: true, name: true, code: true } },
            customer: { select: { id: true, name: true, phone: true } },
            items: true,
          },
        });

        if (retentionPlan && this.loyaltyService) {
          const payableAmount = this.roundMoney(
            Math.max(0, subtotal - discountAmount),
          );
          await this.loyaltyService.finalizeCheckoutRetentionInTx(tx, {
            customer,
            orderId: order.id,
            invoiceNo,
            payableAmount,
            plan: retentionPlan,
          });
        }

        return {
          ...order,
          paymentState: dto.paymentMethod === 'COD' ? 'UNPAID' : 'PENDING',
        };
      },
      { maxWait: 10_000, timeout: 20_000 },
    );

    this.clearCatalogCache();
    return result;
  }

  async trackOrder(query: StorefrontTrackOrderQueryDto) {
    const invoiceNo = query.orderNo.trim();
    const phone = query.phone.trim();

    const order = await this.prisma.order.findUnique({
      where: { invoiceNo },
      include: {
        customer: { select: { name: true, phone: true } },
        branch: { select: { id: true, name: true } },
        items: {
          select: {
            id: true,
            productName: true,
            variantName: true,
            sku: true,
            quantity: true,
            unitPrice: true,
            discount: true,
            totalPrice: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(
        'Order not found for the provided order number and phone',
      );
    }

    const shippingPhone =
      order.shippingInfo &&
      typeof order.shippingInfo === 'object' &&
      !Array.isArray(order.shippingInfo)
        ? (order.shippingInfo as Record<string, unknown>).phone
        : undefined;

    if (order.customer?.phone !== phone && shippingPhone !== phone) {
      throw new NotFoundException(
        'Order not found for the provided order number and phone',
      );
    }

    return {
      id: order.id,
      invoiceNo: order.invoiceNo,
      status: order.status,
      channel: order.channel,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      subtotal: Number(order.subtotal),
      deliveryCharge: Number(order.deliveryCharge),
      discountAmount: Number(order.discountAmount),
      grandTotal: Number(order.grandTotal),
      paidAmount: Number(order.paidAmount),
      dueAmount: Number(order.dueAmount),
      shippingInfo: order.shippingInfo,
      note: order.note,
      branch: order.branch,
      customer: order.customer,
      items: order.items.map((item) => ({
        ...item,
        unitPrice: Number(item.unitPrice),
        discount: Number(item.discount),
        totalPrice: Number(item.totalPrice),
      })),
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };
  }
}
