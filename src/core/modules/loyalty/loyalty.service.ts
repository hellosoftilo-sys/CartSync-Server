import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { UpdateLoyaltySettingDto } from './dto/loyalty.dto.js';

export type MemberTier = 'REGULAR' | 'SILVER' | 'GOLD' | 'VIP';

export interface CustomerSnapshot {
  id: string;
  name: string;
  phone: string;
  loyaltyPoints: number;
  lifetimeSpend: Prisma.Decimal | number;
  memberTier: string;
  referralCode: string | null;
  referredById: string | null;
}

export interface PrepareRetentionInput {
  customer: CustomerSnapshot | null;
  subtotal: number;
  baseDiscountAmount: number;
  redeemPoints?: number;
  referralCode?: string;
}

export interface PreparedRetentionPlan {
  pointsRedeemed: number;
  loyaltyDiscount: number;
  referralDiscount: number;
  pointsEarned: number;
  referrerId: string | null;
  referralBonusPoints: number;
  customerReferralCode: string | null;
  nextVisitVoucherCode: string | null;
  nextVisitVoucherExpiry: Date | null;
  voucherDiscountBdt: number;
  voucherMinOrderBdt: number;
}

const VOUCHER_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

@Injectable()
export class LoyaltyService {
  constructor(private readonly prisma: PrismaService) {}

  private roundMoney(value: number): number {
    return Number(value.toFixed(2));
  }

  computeTier(lifetimeSpend: number): MemberTier {
    if (lifetimeSpend >= 25_000) return 'VIP';
    if (lifetimeSpend >= 10_000) return 'GOLD';
    if (lifetimeSpend >= 5_000) return 'SILVER';
    return 'REGULAR';
  }

  async getOrCreateSettings(tx?: Prisma.TransactionClient) {
    const db = tx ?? this.prisma;
    const existing = await db.loyaltySetting.findUnique({
      where: { id: 'default' },
    });
    if (existing) {
      return existing;
    }
    return db.loyaltySetting.create({
      data: { id: 'default' },
    });
  }

  async getSettings() {
    const setting = await this.getOrCreateSettings();
    return this.formatSetting(setting);
  }

  async updateSettings(dto: UpdateLoyaltySettingDto) {
    const updateData: Prisma.LoyaltySettingUpdateInput = {
      ...(dto.earnRatePercent !== undefined
        ? { earnRatePercent: dto.earnRatePercent }
        : {}),
      ...(dto.pointValueBdt !== undefined
        ? { pointValueBdt: dto.pointValueBdt }
        : {}),
      ...(dto.minRedeemPoints !== undefined
        ? { minRedeemPoints: dto.minRedeemPoints }
        : {}),
      ...(dto.voucherEnabled !== undefined
        ? { voucherEnabled: dto.voucherEnabled }
        : {}),
      ...(dto.voucherDiscountBdt !== undefined
        ? { voucherDiscountBdt: dto.voucherDiscountBdt }
        : {}),
      ...(dto.voucherMinOrderBdt !== undefined
        ? { voucherMinOrderBdt: dto.voucherMinOrderBdt }
        : {}),
      ...(dto.voucherValidDays !== undefined
        ? { voucherValidDays: dto.voucherValidDays }
        : {}),
      ...(dto.referralBonusBdt !== undefined
        ? { referralBonusBdt: dto.referralBonusBdt }
        : {}),
    };

    const updated = await this.prisma.loyaltySetting.upsert({
      where: { id: 'default' },
      update: updateData,
      create: {
        id: 'default',
        ...(dto.earnRatePercent !== undefined
          ? { earnRatePercent: dto.earnRatePercent }
          : {}),
        ...(dto.pointValueBdt !== undefined
          ? { pointValueBdt: dto.pointValueBdt }
          : {}),
        ...(dto.minRedeemPoints !== undefined
          ? { minRedeemPoints: dto.minRedeemPoints }
          : {}),
        ...(dto.voucherEnabled !== undefined
          ? { voucherEnabled: dto.voucherEnabled }
          : {}),
        ...(dto.voucherDiscountBdt !== undefined
          ? { voucherDiscountBdt: dto.voucherDiscountBdt }
          : {}),
        ...(dto.voucherMinOrderBdt !== undefined
          ? { voucherMinOrderBdt: dto.voucherMinOrderBdt }
          : {}),
        ...(dto.voucherValidDays !== undefined
          ? { voucherValidDays: dto.voucherValidDays }
          : {}),
        ...(dto.referralBonusBdt !== undefined
          ? { referralBonusBdt: dto.referralBonusBdt }
          : {}),
      },
    });

    return this.formatSetting(updated);
  }

  async getCustomerLoyaltyByPhone(phone: string) {
    const normalizedPhone = phone.trim();
    const customer = await this.prisma.customer.findUnique({
      where: { phone: normalizedPhone },
    });

    if (!customer) {
      throw new NotFoundException(
        `Customer with phone "${normalizedPhone}" not found`,
      );
    }

    const [setting, transactions] = await Promise.all([
      this.getOrCreateSettings(),
      this.prisma.loyaltyTransaction.findMany({
        where: { customerId: customer.id },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    const pointValueBdt = Number(setting.pointValueBdt);
    const walletValueBdt = this.roundMoney(
      customer.loyaltyPoints * pointValueBdt,
    );

    return {
      customerId: customer.id,
      name: customer.name,
      phone: customer.phone,
      loyaltyPoints: customer.loyaltyPoints,
      walletValueBdt,
      memberTier: customer.memberTier,
      lifetimeSpend: Number(customer.lifetimeSpend),
      referralCode: customer.referralCode,
      transactions,
    };
  }

  private formatSetting(setting: {
    id: string;
    earnRatePercent: Prisma.Decimal;
    pointValueBdt: Prisma.Decimal;
    minRedeemPoints: number;
    voucherEnabled: boolean;
    voucherDiscountBdt: Prisma.Decimal;
    voucherMinOrderBdt: Prisma.Decimal;
    voucherValidDays: number;
    referralBonusBdt: Prisma.Decimal;
  }) {
    return {
      id: setting.id,
      earnRatePercent: Number(setting.earnRatePercent),
      pointValueBdt: Number(setting.pointValueBdt),
      minRedeemPoints: setting.minRedeemPoints,
      voucherEnabled: setting.voucherEnabled,
      voucherDiscountBdt: Number(setting.voucherDiscountBdt),
      voucherMinOrderBdt: Number(setting.voucherMinOrderBdt),
      voucherValidDays: setting.voucherValidDays,
      referralBonusBdt: Number(setting.referralBonusBdt),
    };
  }

  async generateUniqueReferralCode(
    tx: Prisma.TransactionClient,
    name: string,
    phone: string,
  ): Promise<string> {
    const cleanName = name.replace(/[^a-zA-Z]/g, '').toUpperCase();
    const prefix = (cleanName || 'CUST').slice(0, 4).padEnd(4, 'X');
    const digits = phone.replace(/\D/g, '');
    const suffix = digits.slice(-4).padStart(4, '0');
    const base = `${prefix}${suffix}`;

    const existing = await tx.customer.findUnique({
      where: { referralCode: base },
      select: { id: true },
    });
    if (!existing) {
      return base;
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const rand = VOUCHER_CHARSET[randomBytes(1)[0] % VOUCHER_CHARSET.length];
      const candidate = `${base}${rand}`;
      const clash = await tx.customer.findUnique({
        where: { referralCode: candidate },
        select: { id: true },
      });
      if (!clash) {
        return candidate;
      }
    }

    return `${prefix}${randomBytes(2).toString('hex').toUpperCase()}`;
  }

  async generateUniqueVoucherCode(
    tx: Prisma.TransactionClient,
  ): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const bytes = randomBytes(4);
      let suffix = '';
      for (let i = 0; i < 4; i++) {
        suffix += VOUCHER_CHARSET[bytes[i] % VOUCHER_CHARSET.length];
      }
      const code = `NEXT-${suffix}`;
      const existing = await tx.promoCoupon.findUnique({
        where: { code },
        select: { id: true },
      });
      if (!existing) {
        return code;
      }
    }
    return `NEXT-${randomBytes(3).toString('hex').toUpperCase()}`;
  }

  async prepareCheckoutRetentionInTx(
    tx: Prisma.TransactionClient,
    input: PrepareRetentionInput,
  ): Promise<PreparedRetentionPlan> {
    const redeemPoints = input.redeemPoints ?? 0;
    const referralCode = input.referralCode?.trim().toUpperCase();

    if (!input.customer && (redeemPoints > 0 || Boolean(referralCode))) {
      throw new BadRequestException(
        'A customer is required to redeem loyalty points or apply a referral code',
      );
    }

    const setting = await this.getOrCreateSettings(tx);
    const pointValueBdt = Number(setting.pointValueBdt);
    const earnRatePercent = Number(setting.earnRatePercent);
    const referralBonusBdt = Number(setting.referralBonusBdt);
    const voucherDiscountBdt = Number(setting.voucherDiscountBdt);
    const voucherMinOrderBdt = Number(setting.voucherMinOrderBdt);

    let pointsRedeemed = 0;
    let loyaltyDiscount = 0;
    if (redeemPoints > 0 && input.customer) {
      if (redeemPoints < setting.minRedeemPoints) {
        throw new BadRequestException(
          `Minimum ${setting.minRedeemPoints} points required to redeem`,
        );
      }
      if (input.customer.loyaltyPoints < redeemPoints) {
        throw new BadRequestException(
          `Insufficient loyalty points. Available: ${input.customer.loyaltyPoints}, requested: ${redeemPoints}`,
        );
      }
      pointsRedeemed = redeemPoints;
      loyaltyDiscount = this.roundMoney(pointsRedeemed * pointValueBdt);
    }

    let referrerId: string | null = null;
    let referralDiscount = 0;
    let referralBonusPoints = 0;

    if (referralCode && input.customer) {
      const referrer = await tx.customer.findUnique({
        where: { referralCode },
        select: { id: true },
      });

      if (!referrer) {
        throw new BadRequestException(
          `Referral code "${referralCode}" is invalid`,
        );
      }
      if (referrer.id === input.customer.id) {
        throw new BadRequestException(
          'You cannot apply your own referral code',
        );
      }

      const completedOrderCount = await tx.order.count({
        where: {
          customerId: input.customer.id,
          status: OrderStatus.COMPLETED,
        },
      });

      if (completedOrderCount > 0 || input.customer.referredById) {
        throw new BadRequestException(
          'Referral code can only be used on your first order',
        );
      }

      referrerId = referrer.id;
      referralDiscount = this.roundMoney(referralBonusBdt);
      referralBonusPoints = Math.floor(referralBonusBdt);
    }

    const totalDiscount = this.roundMoney(
      input.baseDiscountAmount + loyaltyDiscount + referralDiscount,
    );
    const payableAmount = this.roundMoney(
      Math.max(0, input.subtotal - totalDiscount),
    );

    const pointsEarned = input.customer
      ? Math.floor(payableAmount * (earnRatePercent / 100))
      : 0;

    let customerReferralCode: string | null =
      input.customer?.referralCode ?? null;
    if (input.customer && !customerReferralCode) {
      customerReferralCode = await this.generateUniqueReferralCode(
        tx,
        input.customer.name,
        input.customer.phone,
      );
    }

    let nextVisitVoucherCode: string | null = null;
    let nextVisitVoucherExpiry: Date | null = null;
    if (setting.voucherEnabled) {
      nextVisitVoucherCode = await this.generateUniqueVoucherCode(tx);
      nextVisitVoucherExpiry = new Date(
        Date.now() + setting.voucherValidDays * 24 * 60 * 60 * 1000,
      );
    }

    return {
      pointsRedeemed,
      loyaltyDiscount,
      referralDiscount,
      pointsEarned,
      referrerId,
      referralBonusPoints,
      customerReferralCode,
      nextVisitVoucherCode,
      nextVisitVoucherExpiry,
      voucherDiscountBdt,
      voucherMinOrderBdt,
    };
  }

  async finalizeCheckoutRetentionInTx(
    tx: Prisma.TransactionClient,
    params: {
      customer: CustomerSnapshot | null;
      orderId: string;
      invoiceNo: string;
      payableAmount: number;
      plan: PreparedRetentionPlan;
    },
  ): Promise<void> {
    const { customer, orderId, invoiceNo, payableAmount, plan } = params;

    if (customer) {
      const nextLifetimeSpend = this.roundMoney(
        Number(customer.lifetimeSpend) + payableAmount,
      );
      const nextTier = this.computeTier(nextLifetimeSpend);
      const netPointsDelta = plan.pointsEarned - plan.pointsRedeemed;

      await tx.customer.update({
        where: { id: customer.id },
        data: {
          loyaltyPoints: { increment: netPointsDelta },
          loyaltyPts: { increment: netPointsDelta },
          lifetimeSpend: nextLifetimeSpend,
          memberTier: nextTier,
          ...(customer.referralCode
            ? {}
            : { referralCode: plan.customerReferralCode }),
          ...(plan.referrerId ? { referredById: plan.referrerId } : {}),
        },
      });

      if (plan.pointsRedeemed > 0) {
        await tx.loyaltyTransaction.create({
          data: {
            customerId: customer.id,
            orderId,
            type: 'REDEEM',
            points: -plan.pointsRedeemed,
            description: `Redeemed ${plan.pointsRedeemed} points on order ${invoiceNo}`,
          },
        });
      }

      if (plan.pointsEarned > 0) {
        await tx.loyaltyTransaction.create({
          data: {
            customerId: customer.id,
            orderId,
            type: 'EARN',
            points: plan.pointsEarned,
            description: `Earned ${plan.pointsEarned} points on order ${invoiceNo}`,
          },
        });
      }

      if (plan.referrerId && plan.referralBonusPoints > 0) {
        await tx.customer.update({
          where: { id: plan.referrerId },
          data: {
            loyaltyPoints: { increment: plan.referralBonusPoints },
            loyaltyPts: { increment: plan.referralBonusPoints },
          },
        });

        await tx.loyaltyTransaction.create({
          data: {
            customerId: plan.referrerId,
            orderId,
            type: 'REFERRAL_BONUS',
            points: plan.referralBonusPoints,
            description: `Referral bonus for ${customer.name}'s first order ${invoiceNo}`,
          },
        });
      }
    }

    if (plan.nextVisitVoucherCode && plan.nextVisitVoucherExpiry) {
      await tx.promoCoupon.create({
        data: {
          code: plan.nextVisitVoucherCode,
          title: `Next-Visit Voucher (${invoiceNo})`,
          discountType: 'FLAT',
          discountValue: plan.voucherDiscountBdt,
          minOrderAmount: plan.voucherMinOrderBdt,
          validUntil: plan.nextVisitVoucherExpiry,
          usageLimit: 1,
          isActive: true,
        },
      });
    }
  }
}
