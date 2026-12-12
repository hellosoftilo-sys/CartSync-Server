import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '../../../generated/prisma/client.js';
import { CashShiftsService } from './cash-shifts.service.js';

describe('CashShiftsService', () => {
  it('opens a new cash shift on an active branch when none is open', async () => {
    const create = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'shift-1',
      ...data,
      openedAt: new Date('2026-12-13T09:00:00.000Z'),
    }));

    const prisma = {
      branch: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'branch-1',
          name: 'Dhaka Flagship',
          code: 'DHK-01',
          isActive: true,
        }),
      },
      cashShift: {
        findFirst: vi.fn().mockResolvedValue(null),
        create,
      },
    };

    const service = new CashShiftsService(prisma as never);
    const result = await service.openShift(
      { branchId: 'branch-1', openingCash: 5000 },
      'cashier-1',
    );

    expect(result.id).toBe('shift-1');
    expect(result.status).toBe('OPEN');
    expect(result.openingCash).toBe(5000);
    expect(result.openedById).toBe('cashier-1');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          branchId: 'branch-1',
          openedById: 'cashier-1',
          status: 'OPEN',
          openingCash: 5000,
        },
      }),
    );
  });

  it('prevents two simultaneous open shifts on the same branch', async () => {
    const prisma = {
      branch: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'branch-1',
          name: 'Dhaka Flagship',
          code: 'DHK-01',
          isActive: true,
        }),
      },
      cashShift: {
        findFirst: vi.fn().mockResolvedValue({ id: 'shift-existing' }),
        create: vi.fn(),
      },
    };

    const service = new CashShiftsService(prisma as never);

    await expect(
      service.openShift(
        { branchId: 'branch-1', openingCash: 2000 },
        'cashier-2',
      ),
    ).rejects.toThrow(ConflictException);
    expect(prisma.cashShift.create).not.toHaveBeenCalled();
  });

  it('records a petty cash expense on an open shift', async () => {
    const createExpense = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'exp-1',
      ...data,
      spentAt: new Date('2026-12-13T11:30:00.000Z'),
    }));

    const prisma = {
      cashShift: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'shift-1',
          branchId: 'branch-1',
          status: 'OPEN',
        }),
      },
      pettyCashExpense: {
        create: createExpense,
      },
    };

    const service = new CashShiftsService(prisma as never);
    const result = await service.recordExpense(
      'shift-1',
      {
        category: 'tea_snacks',
        amount: 250,
        description: 'Staff tea and biscuits',
        paymentSource: 'CASH_DRAWER',
      },
      'cashier-1',
    );

    expect(result.id).toBe('exp-1');
    expect(result.category).toBe('TEA_SNACKS');
    expect(result.amount).toBe(250);
    expect(result.paymentSource).toBe('CASH_DRAWER');
    expect(createExpense).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId: 'branch-1',
          shiftId: 'shift-1',
          recordedById: 'cashier-1',
          category: 'TEA_SNACKS',
          amount: 250,
          paymentSource: 'CASH_DRAWER',
        }),
      }),
    );
  });

  it('rejects recording petty cash expense on a closed shift', async () => {
    const prisma = {
      cashShift: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'shift-1',
          branchId: 'branch-1',
          status: 'CLOSED',
        }),
      },
      pettyCashExpense: {
        create: vi.fn(),
      },
    };

    const service = new CashShiftsService(prisma as never);

    await expect(
      service.recordExpense(
        'shift-1',
        {
          category: 'TRANSPORT',
          amount: 100,
          description: 'Rickshaw fare',
        },
        'cashier-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('closes shift and calculates expectedCash, shortage discrepancy, and digitalSummary accurately', async () => {
    const openedAt = new Date('2026-12-13T09:00:00.000Z');
    const updateShift = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'shift-1',
      branchId: 'branch-1',
      openedById: 'cashier-1',
      openingCash: 5000,
      openedAt,
      ...data,
      expenses: [],
    }));

    const prisma = {
      cashShift: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'shift-1',
          branchId: 'branch-1',
          openedById: 'cashier-1',
          status: 'OPEN',
          openingCash: 5000,
          openedAt,
          expenses: [],
        }),
        update: updateShift,
      },
      order: {
        findMany: vi
          .fn()
          // 1st call: POS orders during shift
          .mockResolvedValueOnce([
            {
              paymentMethod: PaymentMethod.CASH,
              paidAmount: 2000,
              changeAmount: 0,
              paymentDetails: null,
            },
            {
              paymentMethod: PaymentMethod.SPLIT,
              paidAmount: 1500,
              changeAmount: 0,
              paymentDetails: [
                { method: PaymentMethod.CASH, amount: 500 },
                { method: PaymentMethod.BKASH, amount: 1000 },
              ],
            },
            {
              paymentMethod: PaymentMethod.NAGAD,
              paidAmount: 800,
              changeAmount: 0,
              paymentDetails: null,
            },
            {
              paymentMethod: PaymentMethod.CARD,
              paidAmount: 1200,
              changeAmount: 0,
              paymentDetails: null,
            },
          ])
          // 2nd call: full returned orders without OrderExchange
          .mockResolvedValueOnce([]),
      },
      orderExchange: {
        findMany: vi.fn().mockResolvedValue([
          {
            refundAmount: 300,
            paymentMethod: PaymentMethod.CASH,
          },
        ]),
      },
      pettyCashExpense: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ amount: 200 }, { amount: 150 }]),
      },
    };

    const service = new CashShiftsService(prisma as never);
    // expectedCash = 5000 + (2000 + 500) - 300 - (200 + 150) = 6850
    // countedCash = 6800 -> discrepancy = -50 (SHORTAGE)
    const result = await service.closeShift(
      'shift-1',
      { countedCash: 6800, closingNote: 'Short by 50 BDT' },
      'cashier-1',
    );

    expect(result.status).toBe('CLOSED');
    expect(result.expectedCash).toBe(6850);
    expect(result.countedCash).toBe(6800);
    expect(result.discrepancy).toBe(-50);
    expect(result.summary.discrepancyStatus).toBe('SHORTAGE');
    expect(result.summary.digitalSummary).toEqual({
      BKASH: 1000,
      NAGAD: 800,
      CARD: 1200,
      totalDigital: 3000,
    });
  });

  it('closes shift with exact countedCash resulting in zero discrepancy (BALANCED)', async () => {
    const openedAt = new Date('2026-12-13T09:00:00.000Z');
    const updateShift = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'shift-2',
      branchId: 'branch-1',
      openedById: 'cashier-1',
      openingCash: 1000,
      openedAt,
      ...data,
      expenses: [],
    }));

    const prisma = {
      cashShift: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'shift-2',
          branchId: 'branch-1',
          openedById: 'cashier-1',
          status: 'OPEN',
          openingCash: 1000,
          openedAt,
          expenses: [],
        }),
        update: updateShift,
      },
      order: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              paymentMethod: PaymentMethod.CASH,
              paidAmount: 1500,
              changeAmount: 0,
              paymentDetails: null,
            },
          ])
          .mockResolvedValueOnce([
            {
              paymentMethod: PaymentMethod.CASH,
              paidAmount: 200,
              status: OrderStatus.RETURNED,
              paymentStatus: PaymentStatus.REFUNDED,
            },
          ]),
      },
      orderExchange: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      pettyCashExpense: {
        findMany: vi.fn().mockResolvedValue([{ amount: 100 }]),
      },
    };

    const service = new CashShiftsService(prisma as never);
    // expectedCash = 1000 + 1500 - 200 - 100 = 2200
    const result = await service.closeShift(
      'shift-2',
      { countedCash: 2200 },
      'cashier-1',
    );

    expect(result.expectedCash).toBe(2200);
    expect(result.countedCash).toBe(2200);
    expect(result.discrepancy).toBe(0);
    expect(result.summary.discrepancyStatus).toBe('BALANCED');
  });
});
