import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  StockMovementType,
  TransferStatus,
} from '../../../generated/prisma/client.js';
import { StockTransfersService } from './stock-transfers.service.js';

describe('StockTransfersService', () => {
  it('rejects transfer when source and destination branches are the same', async () => {
    const service = new StockTransfersService({} as never, {} as never);

    await expect(
      service.create({
        fromBranchId: 'b-1',
        toBranchId: 'b-1',
        items: [{ variantId: 'v-1', quantity: 2 }],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('dispatches PENDING transfer and deducts TRANSFER_OUT from source branch', async () => {
    const applyMovementInTx = vi.fn().mockResolvedValue({});
    const tx = {
      stockTransfer: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'trf-1',
          transferNo: 'TRF-20261212-ABC123',
          fromBranchId: 'b-1',
          toBranchId: 'b-2',
          status: TransferStatus.PENDING,
          items: [{ variantId: 'v-1', quantity: 3 }],
        }),
        update: vi.fn().mockResolvedValue({
          id: 'trf-1',
          status: TransferStatus.IN_TRANSIT,
        }),
      },
    };
    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const service = new StockTransfersService(
      prisma as never,
      { applyMovementInTx } as never,
    );

    const result = await service.dispatch('trf-1', 'user-1');
    expect(result.status).toBe(TransferStatus.IN_TRANSIT);
    expect(applyMovementInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        branchId: 'b-1',
        variantId: 'v-1',
        type: StockMovementType.TRANSFER_OUT,
        quantity: 3,
      }),
    );
  });

  it('restores stock to source branch when cancelling an IN_TRANSIT transfer', async () => {
    const applyMovementInTx = vi.fn().mockResolvedValue({});
    const tx = {
      stockTransfer: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'trf-1',
          transferNo: 'TRF-20261212-ABC123',
          fromBranchId: 'b-1',
          toBranchId: 'b-2',
          status: TransferStatus.IN_TRANSIT,
          items: [{ variantId: 'v-1', quantity: 3 }],
        }),
        update: vi.fn().mockResolvedValue({
          id: 'trf-1',
          status: TransferStatus.CANCELLED,
        }),
      },
    };
    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const service = new StockTransfersService(
      prisma as never,
      { applyMovementInTx } as never,
    );

    const result = await service.cancel('trf-1', 'user-1');
    expect(result.status).toBe(TransferStatus.CANCELLED);
    expect(applyMovementInTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        branchId: 'b-1',
        variantId: 'v-1',
        type: StockMovementType.TRANSFER_IN,
        quantity: 3,
      }),
    );
  });
});
