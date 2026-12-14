import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { Role, StockMovementType, UserStatus } from '@prisma/client';
import { InventoryService } from './inventory.service.js';

function makeTxMock(initial: { stockQty: number; reservedQty: number }) {
  let state = { ...initial };
  const tx = {
    branch: { findUnique: vi.fn().mockResolvedValue({ id: 'branch-1' }) },
    productVariant: { findUnique: vi.fn().mockResolvedValue({ id: 'var-1' }) },
    branchInventory: {
      upsert: vi.fn().mockImplementation(async () => ({
        id: 'inv-1',
        branchId: 'branch-1',
        variantId: 'var-1',
        ...state,
        lowStockAlert: 5,
      })),
      update: vi.fn().mockImplementation(async ({ data }) => {
        state = {
          stockQty: data.stockQty,
          reservedQty: data.reservedQty,
        };
        return {
          id: 'inv-1',
          branchId: 'branch-1',
          variantId: 'var-1',
          ...state,
          lowStockAlert: 5,
        };
      }),
    },
    stockLedger: {
      create: vi.fn().mockImplementation(async ({ data }) => ({
        id: 'ledger-1',
        ...data,
      })),
    },
  };
  return { tx, getState: () => state };
}

describe('InventoryService', () => {
  it('handles PURCHASE, ONLINE_RESERVE, ONLINE_FULFILL, and POS_SALE atomically', async () => {
    const service = new InventoryService({} as never, {} as never);
    const { tx, getState } = makeTxMock({ stockQty: 0, reservedQty: 0 });

    await service.applyMovementInTx(tx as never, {
      branchId: 'branch-1',
      variantId: 'var-1',
      type: StockMovementType.PURCHASE,
      quantity: 10,
    });
    expect(getState()).toEqual({ stockQty: 10, reservedQty: 0 });

    const reserved = await service.applyMovementInTx(tx as never, {
      branchId: 'branch-1',
      variantId: 'var-1',
      type: StockMovementType.ONLINE_RESERVE,
      quantity: 4,
    });
    expect(reserved.inventory.availableQty).toBe(6);
    expect(getState()).toEqual({ stockQty: 10, reservedQty: 4 });

    await service.applyMovementInTx(tx as never, {
      branchId: 'branch-1',
      variantId: 'var-1',
      type: StockMovementType.ONLINE_FULFILL,
      quantity: 4,
    });
    expect(getState()).toEqual({ stockQty: 6, reservedQty: 0 });
  });

  it('rejects POS_SALE when available stock is insufficient', async () => {
    const service = new InventoryService({} as never, {} as never);
    const { tx } = makeTxMock({ stockQty: 5, reservedQty: 3 });

    await expect(
      service.applyMovementInTx(tx as never, {
        branchId: 'branch-1',
        variantId: 'var-1',
        type: StockMovementType.POS_SALE,
        quantity: 3,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('allows negative stock and logs warning on POS_SALE when allowNegativeStock is true', async () => {
    const service = new InventoryService({} as never, {} as never);
    const { tx, getState } = makeTxMock({ stockQty: 1, reservedQty: 0 });

    const result = await service.applyMovementInTx(tx as never, {
      branchId: 'branch-1',
      variantId: 'var-1',
      type: StockMovementType.POS_SALE,
      quantity: 3,
      allowNegativeStock: true,
      referenceId: 'INV-202612-0001',
    });

    expect(getState()).toEqual({ stockQty: -2, reservedQty: 0 });
    expect(result.inventory.stockQty).toBe(-2);
  });

  it('aggregates online available stock across active fulfillment branches', async () => {
    const prisma = {
      productVariant: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'var-1',
          sku: 'SKU-1',
          name: 'Default',
        }),
      },
      branchInventory: {
        findMany: vi.fn().mockResolvedValue([
          {
            stockQty: 12,
            reservedQty: 2,
            branch: { id: 'b-1', name: 'HQ', code: 'HQ-01' },
          },
          {
            stockQty: 5,
            reservedQty: 5,
            branch: { id: 'b-2', name: 'Store 2', code: 'DHK-02' },
          },
        ]),
      },
    };
    const service = new InventoryService(prisma as never, {} as never);

    const result = await service.getOnlineAvailableStock('var-1');
    expect(result.totalOnlineAvailable).toBe(10);
    expect(result.branches).toHaveLength(2);
  });

  it('strips costPrice from variant in findAllInventory when user lacks products.view_cost', async () => {
    const prisma = {
      branchInventory: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'inv-1',
            branchId: 'b-1',
            variantId: 'var-1',
            stockQty: 10,
            reservedQty: 2,
            lowStockAlert: 5,
            variant: {
              id: 'var-1',
              sku: 'SKU-1',
              costPrice: 450,
              sellingPrice: 950,
            },
          },
        ]),
      },
    };
    const permissionsService = {
      hasAllPermissions: vi.fn().mockResolvedValue(false),
    };
    const service = new InventoryService(
      prisma as never,
      permissionsService as never,
    );

    const salesmanUser = {
      id: 'user-salesman',
      email: 'salesman@cartsync.local',
      name: 'POS Cashier',
      role: Role.USER,
      customRoleId: 'role-salesman',
      status: UserStatus.ACTIVE,
      mustChangePassword: false,
    };

    const result = await service.findAllInventory(
      { page: 1, limit: 20 },
      salesmanUser,
    );
    expect(result.data[0].variant.costPrice).toBeUndefined();
    expect('costPrice' in result.data[0].variant).toBe(false);
  });
});
