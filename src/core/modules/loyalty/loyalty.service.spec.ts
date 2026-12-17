import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LoyaltyService } from './loyalty.service.js';

function makeDefaultSetting(overrides: Record<string, unknown> = {}) {
  return {
    id: 'default',
    earnRatePercent: new Prisma.Decimal('3.00'),
    pointValueBdt: new Prisma.Decimal('1.00'),
    minRedeemPoints: 50,
    voucherEnabled: true,
    voucherDiscountBdt: new Prisma.Decimal('200.00'),
    voucherMinOrderBdt: new Prisma.Decimal('1000.00'),
    voucherValidDays: 30,
    referralBonusBdt: new Prisma.Decimal('200.00'),
    ...overrides,
  };
}

describe('LoyaltyService', () => {
  let service: LoyaltyService;
  let prisma: {
    loyaltySetting: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
    };
    customer: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    loyaltyTransaction: {
      findMany: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    order: {
      count: ReturnType<typeof vi.fn>;
    };
    promoCoupon: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    prisma = {
      loyaltySetting: {
        findUnique: vi.fn(),
        create: vi.fn(),
        upsert: vi.fn(),
      },
      customer: {
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      loyaltyTransaction: {
        findMany: vi.fn(),
        create: vi.fn(),
      },
      order: {
        count: vi.fn(),
      },
      promoCoupon: {
        findUnique: vi.fn(),
        create: vi.fn(),
      },
    };
    service = new LoyaltyService(prisma as never);
  });

  it('auto-creates default settings when missing and updates settings', async () => {
    const defaultSetting = makeDefaultSetting();
    prisma.loyaltySetting.findUnique.mockResolvedValue(null);
    prisma.loyaltySetting.create.mockResolvedValue(defaultSetting);

    const fetched = await service.getSettings();
    expect(prisma.loyaltySetting.create).toHaveBeenCalledWith({
      data: { id: 'default' },
    });
    expect(fetched).toEqual({
      id: 'default',
      earnRatePercent: 3,
      pointValueBdt: 1,
      minRedeemPoints: 50,
      voucherEnabled: true,
      voucherDiscountBdt: 200,
      voucherMinOrderBdt: 1000,
      voucherValidDays: 30,
      referralBonusBdt: 200,
    });

    const updatedSetting = makeDefaultSetting({
      earnRatePercent: new Prisma.Decimal('5.00'),
      voucherValidDays: 45,
    });
    prisma.loyaltySetting.upsert.mockResolvedValue(updatedSetting);

    const updated = await service.updateSettings({
      earnRatePercent: 5,
      voucherValidDays: 45,
    });
    expect(updated.earnRatePercent).toBe(5);
    expect(updated.voucherValidDays).toBe(45);
  });

  it('looks up customer loyalty profile by phone and computes walletValueBdt', async () => {
    prisma.customer.findUnique.mockResolvedValue({
      id: 'cust-1',
      name: 'Rafiqul Islam',
      phone: '01712344821',
      loyaltyPoints: 150,
      lifetimeSpend: new Prisma.Decimal('6200.00'),
      memberTier: 'SILVER',
      referralCode: 'RAFI4821',
    });
    prisma.loyaltySetting.findUnique.mockResolvedValue(
      makeDefaultSetting({ pointValueBdt: new Prisma.Decimal('1.00') }),
    );
    prisma.loyaltyTransaction.findMany.mockResolvedValue([
      {
        id: 'tx-1',
        customerId: 'cust-1',
        orderId: 'ord-1',
        type: 'EARN',
        points: 150,
        description: 'Earned 150 points on order INV-202612-0001',
        createdAt: new Date('2026-12-17T00:00:00Z'),
      },
    ]);

    const profile = await service.getCustomerLoyaltyByPhone('01712344821');
    expect(profile.loyaltyPoints).toBe(150);
    expect(profile.walletValueBdt).toBe(150);
    expect(profile.memberTier).toBe('SILVER');
    expect(profile.referralCode).toBe('RAFI4821');
    expect(profile.transactions).toHaveLength(1);

    prisma.customer.findUnique.mockResolvedValue(null);
    await expect(
      service.getCustomerLoyaltyByPhone('01900000000'),
    ).rejects.toThrow(NotFoundException);
  });

  it('prepares and finalizes checkout retention: referral code generation, points earn, tier upgrade, and next-visit voucher', async () => {
    prisma.loyaltySetting.findUnique.mockResolvedValue(makeDefaultSetting());
    prisma.customer.findUnique.mockResolvedValue(null);
    prisma.promoCoupon.findUnique.mockResolvedValue(null);

    const customer = {
      id: 'cust-1',
      name: 'Rafiqul Islam',
      phone: '01712344821',
      loyaltyPoints: 0,
      lifetimeSpend: new Prisma.Decimal('0.00'),
      memberTier: 'REGULAR',
      referralCode: null,
      referredById: null,
    };

    const plan = await service.prepareCheckoutRetentionInTx(prisma as never, {
      customer,
      subtotal: 6000,
      baseDiscountAmount: 0,
    });

    expect(plan.customerReferralCode).toBe('RAFI4821');
    expect(plan.pointsEarned).toBe(180); // 3% of 6000
    expect(plan.pointsRedeemed).toBe(0);
    expect(plan.loyaltyDiscount).toBe(0);
    expect(plan.nextVisitVoucherCode).toMatch(/^NEXT-[A-Z0-9]{4}$/);
    expect(plan.nextVisitVoucherExpiry).toBeInstanceOf(Date);

    await service.finalizeCheckoutRetentionInTx(prisma as never, {
      customer,
      orderId: 'ord-1',
      invoiceNo: 'INV-202612-0001',
      payableAmount: 6000,
      plan,
    });

    expect(prisma.customer.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: {
        loyaltyPoints: { increment: 180 },
        loyaltyPts: { increment: 180 },
        lifetimeSpend: 6000,
        memberTier: 'SILVER',
        referralCode: 'RAFI4821',
      },
    });
    expect(prisma.loyaltyTransaction.create).toHaveBeenCalledWith({
      data: {
        customerId: 'cust-1',
        orderId: 'ord-1',
        type: 'EARN',
        points: 180,
        description: 'Earned 180 points on order INV-202612-0001',
      },
    });
    expect(prisma.promoCoupon.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        code: plan.nextVisitVoucherCode,
        discountType: 'FLAT',
        discountValue: 200,
        minOrderAmount: 1000,
        usageLimit: 1,
        isActive: true,
      }),
    });
  });

  it('redeems points and applies referral bonus on first order, rejecting invalid/repeat referrals', async () => {
    prisma.loyaltySetting.findUnique.mockResolvedValue(makeDefaultSetting());
    prisma.promoCoupon.findUnique.mockResolvedValue(null);
    prisma.customer.findUnique.mockImplementation(
      ({ where }: { where: { referralCode?: string } }) => {
        if (where.referralCode === 'RAFI4821') {
          return Promise.resolve({ id: 'referrer-1' });
        }
        return Promise.resolve(null);
      },
    );
    prisma.order.count.mockResolvedValue(0);

    const buyer = {
      id: 'buyer-1',
      name: 'Nadia Akter',
      phone: '01812349988',
      loyaltyPoints: 100,
      lifetimeSpend: new Prisma.Decimal('0.00'),
      memberTier: 'REGULAR',
      referralCode: 'NADI9988',
      referredById: null,
    };

    const plan = await service.prepareCheckoutRetentionInTx(prisma as never, {
      customer: buyer,
      subtotal: 2000,
      baseDiscountAmount: 0,
      redeemPoints: 60,
      referralCode: 'rafi4821',
    });

    expect(plan.pointsRedeemed).toBe(60);
    expect(plan.loyaltyDiscount).toBe(60);
    expect(plan.referralDiscount).toBe(200);
    expect(plan.referrerId).toBe('referrer-1');
    expect(plan.referralBonusPoints).toBe(200);
    // payable = 2000 - 60 - 200 = 1740 -> 3% = 52 pts
    expect(plan.pointsEarned).toBe(52);

    await service.finalizeCheckoutRetentionInTx(prisma as never, {
      customer: buyer,
      orderId: 'ord-2',
      invoiceNo: 'INV-202612-0002',
      payableAmount: 1740,
      plan,
    });

    expect(prisma.customer.update).toHaveBeenCalledWith({
      where: { id: 'referrer-1' },
      data: {
        loyaltyPoints: { increment: 200 },
        loyaltyPts: { increment: 200 },
      },
    });
    expect(prisma.loyaltyTransaction.create).toHaveBeenCalledWith({
      data: {
        customerId: 'referrer-1',
        orderId: 'ord-2',
        type: 'REFERRAL_BONUS',
        points: 200,
        description: "Referral bonus for Nadia Akter's first order INV-202612-0002",
      },
    });

    // Rejects below minRedeemPoints
    await expect(
      service.prepareCheckoutRetentionInTx(prisma as never, {
        customer: buyer,
        subtotal: 1000,
        baseDiscountAmount: 0,
        redeemPoints: 10,
      }),
    ).rejects.toThrow(BadRequestException);

    // Rejects referral on repeat order
    prisma.order.count.mockResolvedValue(1);
    await expect(
      service.prepareCheckoutRetentionInTx(prisma as never, {
        customer: buyer,
        subtotal: 1000,
        baseDiscountAmount: 0,
        referralCode: 'RAFI4821',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
