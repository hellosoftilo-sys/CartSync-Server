import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PaymentStatus } from '../../../generated/prisma/client.js';
import { CustomersService } from './customers.service.js';

describe('CustomersService', () => {
  it('settles customer due balance across open orders in FIFO order', async () => {
    const orderUpdate = vi.fn().mockResolvedValue({});
    const customerUpdate = vi.fn().mockResolvedValue({
      id: 'cust-1',
      dueBalance: 50,
    });

    const tx = {
      customer: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'cust-1',
          dueBalance: 200,
        }),
        update: customerUpdate,
      },
      order: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'ord-1', paidAmount: 0, dueAmount: 100 },
          { id: 'ord-2', paidAmount: 50, dueAmount: 100 },
        ]),
        update: orderUpdate,
      },
    };

    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const service = new CustomersService(prisma as never);
    const result = await service.payDue('cust-1', { amount: 150 });

    expect(result.previousDueBalance).toBe(200);
    expect(result.newDueBalance).toBe(50);
    expect(result.settledOrderIds).toEqual(['ord-1', 'ord-2']);
    expect(orderUpdate).toHaveBeenNthCalledWith(1, {
      where: { id: 'ord-1' },
      data: {
        paidAmount: 100,
        dueAmount: 0,
        paymentStatus: PaymentStatus.PAID,
      },
    });
    expect(orderUpdate).toHaveBeenNthCalledWith(2, {
      where: { id: 'ord-2' },
      data: {
        paidAmount: 100,
        dueAmount: 50,
        paymentStatus: PaymentStatus.PARTIAL,
      },
    });
  });

  it('rejects due payment exceeding current dueBalance', async () => {
    const tx = {
      customer: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'cust-1',
          dueBalance: 50,
        }),
      },
    };
    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const service = new CustomersService(prisma as never);
    await expect(service.payDue('cust-1', { amount: 75 })).rejects.toThrow(
      BadRequestException,
    );
  });
});
