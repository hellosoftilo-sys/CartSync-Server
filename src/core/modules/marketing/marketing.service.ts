import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus, Prisma, PromoCoupon } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service.js';
import {
  AudienceSegment,
  CreatePromoCouponDto,
  SendCampaignDto,
  UpsertStoreBannerDto,
  ValidateCouponDto,
} from './dto/marketing.dto.js';

const BANNER_CACHE_TTL_MS = 30_000;
const SIXTY_DAYS_MS = 60 * 24 * 60 * 60 * 1000;
const VIP_MIN_ORDERS = 2;
const VIP_MIN_SPEND = 5000;

const COMPLETED_ORDER_STATUSES = new Set<OrderStatus>([
  OrderStatus.COMPLETED,
  OrderStatus.DELIVERED,
]);

export interface BannerCacheEntry {
  value: unknown;
  expiresAt: number;
}

export interface CampaignRecipient {
  customerId: string;
  name: string;
  phone: string;
  personalizedMessage: string;
  whatsappDeepLink: string;
}

@Injectable()
export class MarketingService {
  private readonly logger = new Logger(MarketingService.name);
  private bannerCache: BannerCacheEntry | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  private roundMoney(value: number): number {
    return Number(value.toFixed(2));
  }

  private normalizeCode(code: string): string {
    return code.trim().toUpperCase();
  }

  invalidateBannerCache(): void {
    this.bannerCache = null;
  }

  private serializeCoupon(coupon: PromoCoupon) {
    return {
      ...coupon,
      discountValue: Number(coupon.discountValue),
      minOrderAmount:
        coupon.minOrderAmount != null ? Number(coupon.minOrderAmount) : null,
      maxDiscountAmount:
        coupon.maxDiscountAmount != null
          ? Number(coupon.maxDiscountAmount)
          : null,
    };
  }

  private extractAttribute(attributes: unknown, key: string): string | null {
    if (
      !attributes ||
      typeof attributes !== 'object' ||
      Array.isArray(attributes)
    ) {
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

  async getPublicBanner() {
    const now = Date.now();
    if (this.bannerCache && this.bannerCache.expiresAt > now) {
      return this.bannerCache.value;
    }

    const [latestBanner, dealProducts] = await Promise.all([
      this.prisma.storeBanner.findFirst({
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.product.findMany({
        where: {
          isActive: true,
          isOnlineVisible: true,
          variants: {
            some: {
              discountPrice: { not: null },
              inventories: {
                some: {
                  branch: { isActive: true, isOnlineFulfillment: true },
                  stockQty: { gt: 0 },
                },
              },
            },
          },
        },
        include: {
          category: { select: { id: true, name: true, slug: true } },
          brand: {
            select: { id: true, name: true, slug: true, logoUrl: true },
          },
          variants: {
            orderBy: { createdAt: 'asc' },
            include: {
              inventories: {
                where: {
                  branch: { isActive: true, isOnlineFulfillment: true },
                },
                select: { stockQty: true, reservedQty: true },
              },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
        take: 8,
      }),
    ]);

    const isBannerActive =
      latestBanner !== null &&
      latestBanner.isActive &&
      (!latestBanner.endsAt || latestBanner.endsAt.getTime() > now);

    const flashDeals = dealProducts.map((product) => {
      const imageSet = new Set<string>();
      if (product.thumbnailUrl) imageSet.add(product.thumbnailUrl);
      for (const url of product.galleryUrls ?? []) {
        if (url) imageSet.add(url);
      }

      const variants = product.variants.map((v) => ({
        id: v.id,
        name: v.name,
        sku: v.sku,
        size: this.extractAttribute(v.attributes, 'size'),
        color: this.extractAttribute(v.attributes, 'color'),
        sellingPrice: Number(v.sellingPrice),
        discountPrice: v.discountPrice != null ? Number(v.discountPrice) : null,
        availableStock: (v.inventories ?? []).reduce(
          (sum, inv) => sum + Math.max(0, inv.stockQty - inv.reservedQty),
          0,
        ),
      }));

      const sellingPrices = variants.map((v) => v.sellingPrice);
      const discountPrices = variants
        .map((v) => v.discountPrice)
        .filter((p): p is number => p !== null);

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
        totalStock: variants.reduce((sum, v) => sum + v.availableStock, 0),
        variants,
        createdAt: product.createdAt,
      };
    })
      .filter((product) => product.totalStock > 0)
      .slice(0, 8);

    const payload = {
      banner: isBannerActive ? latestBanner : null,
      flashDeals,
    };

    this.bannerCache = {
      value: payload,
      expiresAt: now + BANNER_CACHE_TTL_MS,
    };

    return payload;
  }

  async upsertBanner(dto: UpsertStoreBannerDto) {
    const normalizedCoupon = dto.couponCode?.trim()
      ? this.normalizeCode(dto.couponCode)
      : null;

    let endsAt: Date | null | undefined;
    if (dto.endsAt === null) {
      endsAt = null;
    } else if (dto.endsAt !== undefined) {
      endsAt = new Date(dto.endsAt);
      if (Number.isNaN(endsAt.getTime())) {
        throw new BadRequestException('Invalid endsAt timestamp');
      }
    }

    if (normalizedCoupon) {
      const linkedCoupon = await this.prisma.promoCoupon.findUnique({
        where: { code: normalizedCoupon },
      });
      if (linkedCoupon && !linkedCoupon.isActive) {
        await this.prisma.promoCoupon.update({
          where: { id: linkedCoupon.id },
          data: { isActive: true },
        });
      }
    }

    const existing = await this.prisma.storeBanner.findFirst({
      orderBy: { updatedAt: 'desc' },
    });

    const data = {
      headline: dto.headline.trim(),
      badgeText: dto.badgeText !== undefined ? dto.badgeText?.trim() || null : undefined,
      ctaText: dto.ctaText !== undefined ? dto.ctaText?.trim() || null : undefined,
      ctaLink: dto.ctaLink !== undefined ? dto.ctaLink?.trim() || '/shop' : '/shop',
      couponCode: normalizedCoupon,
      ...(endsAt !== undefined ? { endsAt } : {}),
      isActive: dto.isActive ?? true,
    };

    const banner = existing
      ? await this.prisma.storeBanner.update({
          where: { id: existing.id },
          data,
        })
      : await this.prisma.storeBanner.create({
          data: {
            ...data,
            endsAt: endsAt ?? null,
          },
        });

    this.invalidateBannerCache();
    return banner;
  }

  async listCoupons() {
    const coupons = await this.prisma.promoCoupon.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return coupons.map((c) => this.serializeCoupon(c));
  }

  async createCoupon(dto: CreatePromoCouponDto) {
    const code = this.normalizeCode(dto.code);
    if (!code) {
      throw new BadRequestException('Coupon code is required');
    }

    if (dto.discountType === 'PERCENTAGE' && dto.discountValue > 100) {
      throw new BadRequestException(
        'Percentage discount value cannot exceed 100',
      );
    }

    const validUntil = new Date(dto.validUntil);
    if (Number.isNaN(validUntil.getTime())) {
      throw new BadRequestException('Invalid validUntil date');
    }

    const existing = await this.prisma.promoCoupon.findUnique({
      where: { code },
    });
    if (existing) {
      throw new ConflictException(`Promo coupon "${code}" already exists`);
    }

    const created = await this.prisma.promoCoupon.create({
      data: {
        code,
        title: dto.title.trim(),
        discountType: dto.discountType,
        discountValue: dto.discountValue,
        minOrderAmount: dto.minOrderAmount ?? null,
        maxDiscountAmount: dto.maxDiscountAmount ?? null,
        validUntil,
        usageLimit: dto.usageLimit ?? null,
        isActive: dto.isActive ?? true,
      },
    });

    return this.serializeCoupon(created);
  }

  private evaluateCoupon(
    coupon: PromoCoupon | null,
    normalizedCode: string,
    subtotal: number,
  ) {
    if (!coupon) {
      throw new BadRequestException(
        `Promo coupon "${normalizedCode}" was not found`,
      );
    }

    if (!coupon.isActive) {
      throw new BadRequestException(
        `Promo coupon "${normalizedCode}" is currently inactive`,
      );
    }

    if (coupon.validUntil.getTime() <= Date.now()) {
      throw new BadRequestException(
        `Promo coupon "${normalizedCode}" has expired`,
      );
    }

    if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) {
      throw new BadRequestException(
        `Promo coupon "${normalizedCode}" has reached its usage limit`,
      );
    }

    const minOrder =
      coupon.minOrderAmount != null ? Number(coupon.minOrderAmount) : null;
    if (minOrder !== null && subtotal < minOrder) {
      throw new BadRequestException(
        `Minimum order amount of ৳${minOrder} is required for coupon "${normalizedCode}"`,
      );
    }

    const discountValue = Number(coupon.discountValue);
    let discountAmount = 0;

    if (coupon.discountType === 'FLAT') {
      discountAmount = Math.min(subtotal, discountValue);
    } else if (coupon.discountType === 'PERCENTAGE') {
      const raw = (subtotal * discountValue) / 100;
      const maxDiscount =
        coupon.maxDiscountAmount != null
          ? Number(coupon.maxDiscountAmount)
          : null;
      const capped = maxDiscount !== null ? Math.min(raw, maxDiscount) : raw;
      discountAmount = Math.min(subtotal, capped);
    } else {
      throw new BadRequestException(
        `Unsupported coupon discount type "${coupon.discountType}"`,
      );
    }

    return {
      valid: true as const,
      code: coupon.code,
      title: coupon.title,
      discountType: coupon.discountType,
      discountValue,
      discountAmount: this.roundMoney(Math.max(0, discountAmount)),
    };
  }

  async validateCoupon(dto: ValidateCouponDto) {
    const code = this.normalizeCode(dto.code);
    const coupon = await this.prisma.promoCoupon.findUnique({
      where: { code },
    });
    return this.evaluateCoupon(coupon, code, dto.subtotal);
  }

  async redeemCouponInTx(
    tx: Prisma.TransactionClient,
    rawCode: string,
    subtotal: number,
  ) {
    const code = this.normalizeCode(rawCode);
    const coupon = await tx.promoCoupon.findUnique({
      where: { code },
    });

    const evaluated = this.evaluateCoupon(coupon, code, subtotal);

    if (coupon!.usageLimit !== null) {
      const updated = await tx.promoCoupon.updateMany({
        where: {
          id: coupon!.id,
          usedCount: { lt: coupon!.usageLimit },
        },
        data: { usedCount: { increment: 1 } },
      });
      if (updated.count === 0) {
        throw new BadRequestException(
          `Promo coupon "${code}" has reached its usage limit`,
        );
      }
    } else {
      await tx.promoCoupon.update({
        where: { id: coupon!.id },
        data: { usedCount: { increment: 1 } },
      });
    }

    return evaluated;
  }

  formatBangladeshPhone(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    if (digits.startsWith('01') && digits.length === 11) {
      return `88${digits}`;
    }
    return digits;
  }

  private isValidPhone(phone: string | null | undefined): boolean {
    if (!phone) return false;
    const digits = phone.replace(/\D/g, '');
    return digits.length >= 10;
  }

  private async resolveSegmentCustomers(segment: AudienceSegment) {
    const customers = await this.prisma.customer.findMany({
      include: {
        orders: {
          select: {
            id: true,
            status: true,
            grandTotal: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const cutoffMs = Date.now() - SIXTY_DAYS_MS;

    return customers.filter((customer) => {
      if (!this.isValidPhone(customer.phone)) {
        return false;
      }

      if (segment === 'ALL_CUSTOMERS') {
        return true;
      }

      if (segment === 'VIP_REPEAT') {
        const completedOrders = customer.orders.filter((o) =>
          COMPLETED_ORDER_STATUSES.has(o.status),
        );
        const totalSpend = completedOrders.reduce(
          (sum, o) => sum + Number(o.grandTotal),
          0,
        );
        return (
          completedOrders.length >= VIP_MIN_ORDERS || totalSpend >= VIP_MIN_SPEND
        );
      }

      if (segment === 'INACTIVE_60_DAYS') {
        if (customer.orders.length === 0) {
          return false;
        }
        const lastOrderAt = customer.orders[0].createdAt.getTime();
        return lastOrderAt <= cutoffMs;
      }

      return false;
    });
  }

  async getAudiences() {
    const [allCustomers, vipCustomers, inactiveCustomers] = await Promise.all([
      this.resolveSegmentCustomers('ALL_CUSTOMERS'),
      this.resolveSegmentCustomers('VIP_REPEAT'),
      this.resolveSegmentCustomers('INACTIVE_60_DAYS'),
    ]);

    const toPreview = (
      list: Awaited<ReturnType<typeof this.resolveSegmentCustomers>>,
    ) =>
      list.slice(0, 10).map((c) => ({
        customerId: c.id,
        name: c.name,
        phone: c.phone,
        totalOrders: c.orders.length,
        lastOrderAt: c.orders[0]?.createdAt ?? null,
      }));

    return {
      ALL_CUSTOMERS: {
        segment: 'ALL_CUSTOMERS',
        count: allCustomers.length,
        preview: toPreview(allCustomers),
      },
      VIP_REPEAT: {
        segment: 'VIP_REPEAT',
        count: vipCustomers.length,
        preview: toPreview(vipCustomers),
      },
      INACTIVE_60_DAYS: {
        segment: 'INACTIVE_60_DAYS',
        count: inactiveCustomers.length,
        preview: toPreview(inactiveCustomers),
      },
    };
  }

  private personalizeMessage(
    template: string,
    vars: { customerName: string; couponCode: string; shopUrl: string },
  ): string {
    return template
      .replaceAll('{customer_name}', vars.customerName)
      .replaceAll('{coupon_code}', vars.couponCode)
      .replaceAll('{shop_url}', vars.shopUrl);
  }

  async sendCampaign(dto: SendCampaignDto) {
    const couponCode = dto.couponCode?.trim()
      ? this.normalizeCode(dto.couponCode)
      : null;

    const targetCustomers = await this.resolveSegmentCustomers(
      dto.audienceSegment,
    );

    const shopUrl =
      this.configService.get<string>('FRONTEND_URL') ||
      process.env.FRONTEND_URL ||
      'http://localhost:3001';

    const recipients: CampaignRecipient[] = targetCustomers.map((customer) => {
      const personalizedMessage = this.personalizeMessage(dto.messageTemplate, {
        customerName: customer.name,
        couponCode: couponCode ?? '',
        shopUrl,
      });
      const waPhone = this.formatBangladeshPhone(customer.phone);
      const whatsappDeepLink = `https://wa.me/${waPhone}?text=${encodeURIComponent(
        personalizedMessage,
      )}`;

      return {
        customerId: customer.id,
        name: customer.name,
        phone: customer.phone,
        personalizedMessage,
        whatsappDeepLink,
      };
    });

    const campaign = await this.prisma.marketingCampaign.create({
      data: {
        name: dto.name.trim(),
        channel: dto.channel ?? 'WHATSAPP',
        audienceSegment: dto.audienceSegment,
        messageTemplate: dto.messageTemplate,
        couponCode,
        targetCount: recipients.length,
        sentCount: recipients.length,
        status: 'SENT',
      },
    });

    const webhookUrl =
      this.configService.get<string>('WHATSAPP_WEBHOOK_URL') ||
      process.env.WHATSAPP_WEBHOOK_URL ||
      '';

    if (webhookUrl.trim()) {
      try {
        await fetch(webhookUrl.trim(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            campaignId: campaign.id,
            name: campaign.name,
            channel: campaign.channel,
            audienceSegment: campaign.audienceSegment,
            couponCode: campaign.couponCode,
            recipients,
          }),
          signal: AbortSignal.timeout(5000),
        });
      } catch (err) {
        this.logger.warn(
          `WhatsApp webhook dispatch failed for campaign ${campaign.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return {
      campaign,
      recipients,
    };
  }

  async listCampaigns() {
    const campaigns = await this.prisma.marketingCampaign.findMany({
      orderBy: { createdAt: 'desc' },
    });

    const couponCodes = [
      ...new Set(
        campaigns
          .map((c) => c.couponCode)
          .filter((code): code is string => Boolean(code)),
      ),
    ];

    const coupons =
      couponCodes.length > 0
        ? await this.prisma.promoCoupon.findMany({
            where: { code: { in: couponCodes } },
            select: {
              code: true,
              title: true,
              usedCount: true,
              usageLimit: true,
              isActive: true,
              validUntil: true,
            },
          })
        : [];

    const couponMap = new Map(coupons.map((c) => [c.code, c]));

    return campaigns.map((campaign) => ({
      ...campaign,
      couponStats: campaign.couponCode
        ? (couponMap.get(campaign.couponCode) ?? null)
        : null,
    }));
  }
}
