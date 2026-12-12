import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  SalesChannel,
} from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import {
  CloseCashShiftDto,
  OpenCashShiftDto,
  QueryCashShiftsDto,
  RecordPettyCashExpenseDto,
} from './dto/cash-shifts.dto.js';

interface SplitPaymentEntry {
  method?: string;
  amount?: number;
}

export interface ShiftLiveMetrics {
  openingCash: number;
  cashSales: number;
  bkashSales: number;
  nagadSales: number;
  cardSales: number;
  cashDueCollections: number;
  cashRefunds: number;
  pettyCashTotal: number;
  expectedCashInDrawer: number;
}

@Injectable()
export class CashShiftsService {
  constructor(private readonly prisma: PrismaService) {}

  private roundMoney(value: number): number {
    return Number(value.toFixed(2));
  }

  private async computeShiftMetrics(params: {
    branchId: string;
    shiftId: string;
    openedAt: Date;
    closedAt?: Date | null;
    openingCash: number;
  }): Promise<ShiftLiveMetrics> {
    const { branchId, shiftId, openedAt, closedAt, openingCash } = params;

    const dateFilter: Prisma.DateTimeFilter = closedAt
      ? { gte: openedAt, lte: closedAt }
      : { gte: openedAt };

    const [orders, exchanges, returnedOrders, expenses] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          branchId,
          channel: SalesChannel.POS,
          createdAt: dateFilter,
          status: { not: OrderStatus.CANCELLED },
        },
        select: {
          paymentMethod: true,
          paidAmount: true,
          changeAmount: true,
          paymentDetails: true,
        },
      }),
      this.prisma.orderExchange.findMany({
        where: {
          branchId,
          createdAt: dateFilter,
          refundAmount: { gt: 0 },
        },
        select: {
          refundAmount: true,
          paymentMethod: true,
        },
      }),
      this.prisma.order.findMany({
        where: {
          branchId,
          channel: SalesChannel.POS,
          status: OrderStatus.RETURNED,
          paymentStatus: PaymentStatus.REFUNDED,
          hasExchanges: false,
          updatedAt: dateFilter,
        },
        select: {
          paymentMethod: true,
          paidAmount: true,
          paymentDetails: true,
        },
      }),
      this.prisma.pettyCashExpense.findMany({
        where: {
          shiftId,
          paymentSource: 'CASH_DRAWER',
        },
        select: {
          amount: true,
        },
      }),
    ]);

    let cashSales = 0;
    let bkashSales = 0;
    let nagadSales = 0;
    let cardSales = 0;

    for (const order of orders) {
      const paid = Number(order.paidAmount ?? 0);
      if (paid <= 0) continue;

      if (
        order.paymentMethod === PaymentMethod.SPLIT &&
        Array.isArray(order.paymentDetails)
      ) {
        let remainingChange = Number(order.changeAmount ?? 0);
        for (const rawEntry of order.paymentDetails) {
          const entry = rawEntry as SplitPaymentEntry;
          const amount = Number(entry?.amount ?? 0);
          if (amount <= 0) continue;

          if (entry.method === PaymentMethod.CASH) {
            const appliedCash =
              remainingChange > 0
                ? Math.max(0, amount - remainingChange)
                : amount;
            remainingChange = Math.max(0, remainingChange - amount);
            cashSales += appliedCash;
          } else if (entry.method === PaymentMethod.BKASH) {
            bkashSales += amount;
          } else if (entry.method === PaymentMethod.NAGAD) {
            nagadSales += amount;
          } else if (entry.method === PaymentMethod.CARD) {
            cardSales += amount;
          }
        }
      } else if (order.paymentMethod === PaymentMethod.CASH) {
        cashSales += paid;
      } else if (order.paymentMethod === PaymentMethod.BKASH) {
        bkashSales += paid;
      } else if (order.paymentMethod === PaymentMethod.NAGAD) {
        nagadSales += paid;
      } else if (order.paymentMethod === PaymentMethod.CARD) {
        cardSales += paid;
      }
    }

    let cashRefunds = 0;
    for (const exchange of exchanges) {
      if (
        exchange.paymentMethod === null ||
        exchange.paymentMethod === PaymentMethod.CASH
      ) {
        cashRefunds += Number(exchange.refundAmount ?? 0);
      }
    }

    for (const order of returnedOrders) {
      if (order.paymentMethod === PaymentMethod.CASH) {
        cashRefunds += Number(order.paidAmount ?? 0);
      } else if (
        order.paymentMethod === PaymentMethod.SPLIT &&
        Array.isArray(order.paymentDetails)
      ) {
        for (const rawEntry of order.paymentDetails) {
          const entry = rawEntry as SplitPaymentEntry;
          if (entry.method === PaymentMethod.CASH) {
            cashRefunds += Number(entry.amount ?? 0);
          }
        }
      }
    }

    let pettyCashTotal = 0;
    for (const expense of expenses) {
      pettyCashTotal += Number(expense.amount ?? 0);
    }

    const cashDueCollections = 0;
    const roundedOpening = this.roundMoney(openingCash);
    const roundedCashSales = this.roundMoney(cashSales);
    const roundedBkashSales = this.roundMoney(bkashSales);
    const roundedNagadSales = this.roundMoney(nagadSales);
    const roundedCardSales = this.roundMoney(cardSales);
    const roundedCashRefunds = this.roundMoney(cashRefunds);
    const roundedPettyCash = this.roundMoney(pettyCashTotal);

    const expectedCashInDrawer = this.roundMoney(
      roundedOpening +
        roundedCashSales +
        cashDueCollections -
        roundedCashRefunds -
        roundedPettyCash,
    );

    return {
      openingCash: roundedOpening,
      cashSales: roundedCashSales,
      bkashSales: roundedBkashSales,
      nagadSales: roundedNagadSales,
      cardSales: roundedCardSales,
      cashDueCollections,
      cashRefunds: roundedCashRefunds,
      pettyCashTotal: roundedPettyCash,
      expectedCashInDrawer,
    };
  }

  async getActiveShift(branchId: string) {
    const shift = await this.prisma.cashShift.findFirst({
      where: {
        branchId,
        status: 'OPEN',
      },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        openedBy: { select: { id: true, name: true, email: true } },
        expenses: {
          orderBy: { spentAt: 'desc' },
          include: {
            recordedBy: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!shift) {
      return null;
    }

    const metrics = await this.computeShiftMetrics({
      branchId: shift.branchId,
      shiftId: shift.id,
      openedAt: shift.openedAt,
      openingCash: Number(shift.openingCash),
    });

    return {
      ...shift,
      ...metrics,
    };
  }

  async openShift(dto: OpenCashShiftDto, actorId: string) {
    const branch = await this.prisma.branch.findUnique({
      where: { id: dto.branchId },
      select: { id: true, name: true, code: true, isActive: true },
    });
    if (!branch || !branch.isActive) {
      throw new NotFoundException(`Active branch "${dto.branchId}" not found`);
    }

    const existingOpen = await this.prisma.cashShift.findFirst({
      where: {
        branchId: dto.branchId,
        status: 'OPEN',
      },
      select: { id: true },
    });
    if (existingOpen) {
      throw new ConflictException(
        `Branch "${branch.name}" already has an open cash shift`,
      );
    }

    return this.prisma.cashShift.create({
      data: {
        branchId: dto.branchId,
        openedById: actorId,
        status: 'OPEN',
        openingCash: this.roundMoney(dto.openingCash),
      },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        openedBy: { select: { id: true, name: true, email: true } },
      },
    });
  }

  async recordExpense(
    shiftId: string,
    dto: RecordPettyCashExpenseDto,
    actorId: string,
  ) {
    const shift = await this.prisma.cashShift.findUnique({
      where: { id: shiftId },
      select: { id: true, branchId: true, status: true },
    });
    if (!shift) {
      throw new NotFoundException(`Cash shift "${shiftId}" not found`);
    }
    if (shift.status !== 'OPEN') {
      throw new BadRequestException(
        `Cannot record petty cash expense on a ${shift.status} shift`,
      );
    }

    return this.prisma.pettyCashExpense.create({
      data: {
        branchId: shift.branchId,
        shiftId: shift.id,
        recordedById: actorId,
        category: dto.category.trim().toUpperCase(),
        amount: this.roundMoney(dto.amount),
        paymentSource: dto.paymentSource ?? 'CASH_DRAWER',
        description: dto.description.trim(),
      },
      include: {
        recordedBy: { select: { id: true, name: true, email: true } },
      },
    });
  }

  async closeShift(shiftId: string, dto: CloseCashShiftDto, actorId: string) {
    const shift = await this.prisma.cashShift.findUnique({
      where: { id: shiftId },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        openedBy: { select: { id: true, name: true, email: true } },
        expenses: {
          orderBy: { spentAt: 'desc' },
          include: {
            recordedBy: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!shift) {
      throw new NotFoundException(`Cash shift "${shiftId}" not found`);
    }
    if (shift.status !== 'OPEN') {
      throw new BadRequestException(
        `Cash shift "${shiftId}" is already ${shift.status}`,
      );
    }

    const closedAt = new Date();
    const metrics = await this.computeShiftMetrics({
      branchId: shift.branchId,
      shiftId: shift.id,
      openedAt: shift.openedAt,
      closedAt,
      openingCash: Number(shift.openingCash),
    });

    const expectedCash = metrics.expectedCashInDrawer;
    const countedCash = this.roundMoney(dto.countedCash);
    const discrepancy = this.roundMoney(countedCash - expectedCash);

    const digitalSummary = {
      BKASH: metrics.bkashSales,
      NAGAD: metrics.nagadSales,
      CARD: metrics.cardSales,
      totalDigital: this.roundMoney(
        metrics.bkashSales + metrics.nagadSales + metrics.cardSales,
      ),
    };

    const updatedShift = await this.prisma.cashShift.update({
      where: { id: shift.id },
      data: {
        status: 'CLOSED',
        closedAt,
        closedById: actorId,
        expectedCash,
        countedCash,
        discrepancy,
        digitalSummary,
        closingNote: dto.closingNote?.trim(),
      },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        openedBy: { select: { id: true, name: true, email: true } },
        closedBy: { select: { id: true, name: true, email: true } },
        expenses: {
          orderBy: { spentAt: 'desc' },
          include: {
            recordedBy: { select: { id: true, name: true } },
          },
        },
      },
    });

    return {
      ...updatedShift,
      summary: {
        openingCash: metrics.openingCash,
        cashSales: metrics.cashSales,
        cashDueCollections: metrics.cashDueCollections,
        cashRefunds: metrics.cashRefunds,
        pettyCashExpenses: metrics.pettyCashTotal,
        expectedCash,
        countedCash,
        discrepancy,
        digitalSummary,
        discrepancyStatus:
          discrepancy === 0
            ? 'BALANCED'
            : discrepancy < 0
              ? 'SHORTAGE'
              : 'OVERAGE',
      },
    };
  }

  async findAll(query: QueryCashShiftsDto) {
    const { page, limit, branchId, status } = query;
    const where: Prisma.CashShiftWhereInput = {};

    if (branchId) where.branchId = branchId;
    if (status) where.status = status;

    const [data, total] = await Promise.all([
      this.prisma.cashShift.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          branch: { select: { id: true, name: true, code: true } },
          openedBy: { select: { id: true, name: true, email: true } },
          closedBy: { select: { id: true, name: true, email: true } },
          _count: { select: { expenses: true } },
        },
        orderBy: { openedAt: 'desc' },
      }),
      this.prisma.cashShift.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }
}
