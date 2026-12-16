import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { MarketingService } from './marketing.service.js';

function createMockConfig(values: Record<string, string> = {}) {
  return {
    get: vi.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

describe('MarketingService', () => {
  it('caches public banner and flash-deal products for 30s and invalidates on upsertBanner', async () => {
    const activeBanner = {
      id: 'banner-1',
      headline: 'Weekend Flash Sale!',
      badgeText: 'LIMITED OFFER',
      ctaText: 'Shop Deals',
      ctaLink: '/shop',
      couponCode: 'VIP300',
      endsAt: new Date(Date.now() + 3600_000),
      isActive: true,
      updatedAt: new Date(),
    };

    const dealProduct = {
      id: 'prod-1',
      name: 'Premium Panjabi',
      slug: 'premium-panjabi',
      description: 'Festive collection',
      thumbnailUrl: 'https://cdn.example.com/panjabi.jpg',
      galleryUrls: [],
      category: { id: 'cat-1', name: 'Panjabi', slug: 'panjabi' },
      brand: null,
      createdAt: new Date(),
      variants: [
        {
          id: 'var-1',
          name: 'Size: L',
          sku: 'PNJ-L',
          costPrice: 800,
          sellingPrice: 2200,
          discountPrice: 1850,
          attributes: { size: 'L' },
          inventories: [{ stockQty: 10, reservedQty: 2 }],
        },
      ],
    };

    const prisma = {
      storeBanner: {
        findFirst: vi.fn().mockResolvedValue(activeBanner),
        update: vi.fn().mockResolvedValue({
          ...activeBanner,
          headline: 'Updated Flash Sale!',
        }),
        create: vi.fn(),
      },
      promoCoupon: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'c-1',
          code: 'VIP300',
          isActive: false,
        }),
        update: vi.fn().mockResolvedValue({ id: 'c-1', isActive: true }),
      },
      product: {
        findMany: vi.fn().mockResolvedValue([dealProduct]),
      },
    };

    const service = new MarketingService(prisma as never, createMockConfig());

    const first = (await service.getPublicBanner()) as {
      banner: typeof activeBanner | null;
      flashDeals: Array<{ variants: Array<Record<string, unknown>> }>;
    };
    const second = await service.getPublicBanner();

    expect(first).toBe(second);
    expect(first.banner?.headline).toBe('Weekend Flash Sale!');
    expect(first.flashDeals).toHaveLength(1);
    expect(first.flashDeals[0].variants[0]).not.toHaveProperty('costPrice');
    expect(prisma.storeBanner.findFirst).toHaveBeenCalledTimes(1);

    await service.upsertBanner({
      headline: 'Updated Flash Sale!',
      couponCode: 'vip300',
    });

    expect(prisma.promoCoupon.update).toHaveBeenCalledWith({
      where: { id: 'c-1' },
      data: { isActive: true },
    });

    await service.getPublicBanner();
    expect(prisma.storeBanner.findFirst).toHaveBeenCalledTimes(3);
  });

  it('creates and validates FLAT and PERCENTAGE coupons with limits and expiry checks', async () => {
    const future = new Date(Date.now() + 86_400_000);
    const past = new Date(Date.now() - 86_400_000);

    const prisma = {
      promoCoupon: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: 'c-1',
            code: 'FLASH25',
            title: '25% Off',
            discountType: 'PERCENTAGE',
            discountValue: 25,
            minOrderAmount: 1000,
            maxDiscountAmount: 400,
            validUntil: future,
            usageLimit: 50,
            usedCount: 5,
            isActive: true,
            createdAt: new Date(),
          })
          .mockResolvedValueOnce({
            id: 'c-2',
            code: 'EXPIRED10',
            title: 'Expired',
            discountType: 'FLAT',
            discountValue: 100,
            minOrderAmount: null,
            maxDiscountAmount: null,
            validUntil: past,
            usageLimit: null,
            usedCount: 0,
            isActive: true,
            createdAt: new Date(),
          })
          .mockResolvedValueOnce({
            id: 'c-1',
            code: 'FLASH25',
            title: '25% Off',
            discountType: 'PERCENTAGE',
            discountValue: 25,
            minOrderAmount: 1000,
            maxDiscountAmount: 400,
            validUntil: future,
            usageLimit: 50,
            usedCount: 5,
            isActive: true,
            createdAt: new Date(),
          }),
        create: vi.fn().mockResolvedValue({
          id: 'c-1',
          code: 'FLASH25',
          title: '25% Off',
          discountType: 'PERCENTAGE',
          discountValue: 25,
          minOrderAmount: 1000,
          maxDiscountAmount: 400,
          validUntil: future,
          usageLimit: 50,
          usedCount: 0,
          isActive: true,
          createdAt: new Date(),
        }),
      },
    };

    const service = new MarketingService(prisma as never, createMockConfig());

    const created = await service.createCoupon({
      code: ' flash25 ',
      title: '25% Off',
      discountType: 'PERCENTAGE',
      discountValue: 25,
      minOrderAmount: 1000,
      maxDiscountAmount: 400,
      validUntil: future.toISOString(),
      usageLimit: 50,
    });
    expect(created.code).toBe('FLASH25');

    const validated = await service.validateCoupon({
      code: 'flash25',
      subtotal: 2000,
    });
    expect(validated).toEqual({
      valid: true,
      code: 'FLASH25',
      title: '25% Off',
      discountType: 'PERCENTAGE',
      discountValue: 25,
      discountAmount: 400,
    });

    await expect(
      service.validateCoupon({ code: 'EXPIRED10', subtotal: 2000 }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.validateCoupon({ code: 'FLASH25', subtotal: 500 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws ConflictException when creating duplicate coupon code', async () => {
    const prisma = {
      promoCoupon: {
        findUnique: vi.fn().mockResolvedValue({ id: 'c-1', code: 'VIP300' }),
      },
    };
    const service = new MarketingService(prisma as never, createMockConfig());

    await expect(
      service.createCoupon({
        code: 'vip300',
        title: 'VIP 300',
        discountType: 'FLAT',
        discountValue: 300,
        validUntil: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('redeems coupon atomically inside transaction and blocks when usageLimit reached', async () => {
    const future = new Date(Date.now() + 86_400_000);
    const tx = {
      promoCoupon: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'c-1',
          code: 'VIP300',
          discountType: 'FLAT',
          discountValue: 300,
          minOrderAmount: null,
          maxDiscountAmount: null,
          validUntil: future,
          usageLimit: 10,
          usedCount: 9,
          isActive: true,
        }),
        updateMany: vi
          .fn()
          .mockResolvedValueOnce({ count: 1 })
          .mockResolvedValueOnce({ count: 0 }),
      },
    };

    const service = new MarketingService({} as never, createMockConfig());

    const first = await service.redeemCouponInTx(tx as never, 'vip300', 1200);
    expect(first.discountAmount).toBe(300);

    await expect(
      service.redeemCouponInTx(tx as never, 'vip300', 1200),
    ).rejects.toThrow(BadRequestException);
  });

  it('computes audience segments and sends WhatsApp campaign with deep links', async () => {
    const now = Date.now();
    const seventyDaysAgo = new Date(now - 70 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000);

    const customers = [
      {
        id: 'cust-vip',
        name: 'Tariq Ahmed',
        phone: '01711223344',
        orders: [
          {
            id: 'o-1',
            status: OrderStatus.COMPLETED,
            grandTotal: 3200,
            createdAt: twoDaysAgo,
          },
          {
            id: 'o-2',
            status: OrderStatus.DELIVERED,
            grandTotal: 2500,
            createdAt: twoDaysAgo,
          },
        ],
      },
      {
        id: 'cust-inactive',
        name: 'Nadia Islam',
        phone: '01811998877',
        orders: [
          {
            id: 'o-3',
            status: OrderStatus.COMPLETED,
            grandTotal: 1200,
            createdAt: seventyDaysAgo,
          },
        ],
      },
    ];

    const prisma = {
      customer: {
        findMany: vi.fn().mockResolvedValue(customers),
      },
      marketingCampaign: {
        create: vi.fn().mockImplementation(async ({ data }) => ({
          id: 'camp-1',
          ...data,
          createdAt: new Date(),
        })),
      },
    };

    const service = new MarketingService(
      prisma as never,
      createMockConfig({ FRONTEND_URL: 'https://shop.cartsync.com' }),
    );

    const audiences = await service.getAudiences();
    expect(audiences.ALL_CUSTOMERS.count).toBe(2);
    expect(audiences.VIP_REPEAT.count).toBe(1);
    expect(audiences.INACTIVE_60_DAYS.count).toBe(1);

    const result = await service.sendCampaign({
      name: 'VIP Eid Offer',
      audienceSegment: 'VIP_REPEAT',
      messageTemplate:
        'Hi {customer_name}, use {coupon_code} at {shop_url} for ৳300 off!',
      couponCode: 'vip300',
    });

    expect(result.campaign.targetCount).toBe(1);
    expect(result.recipients).toHaveLength(1);
    expect(result.recipients[0].personalizedMessage).toBe(
      'Hi Tariq Ahmed, use VIP300 at https://shop.cartsync.com for ৳300 off!',
    );
    expect(result.recipients[0].whatsappDeepLink).toMatch(
      /^https:\/\/wa\.me\/8801711223344\?text=/,
    );
  });
});
