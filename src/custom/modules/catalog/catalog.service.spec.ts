import { describe, expect, it, vi } from 'vitest';
import { Role, UserStatus } from '../../../generated/prisma/client.js';
import type { AuthenticatedUser } from '../../../core/common/decorators/index.js';
import { CatalogService } from './catalog.service.js';

const SALESMAN_USER: AuthenticatedUser = {
  id: 'user-salesman',
  email: 'salesman@cartsync.local',
  name: 'POS Cashier',
  role: Role.USER,
  customRoleId: 'role-salesman',
  status: UserStatus.ACTIVE,
  mustChangePassword: false,
};

const SUPER_ADMIN_USER: AuthenticatedUser = {
  id: 'user-owner',
  email: 'admin@cartsync.local',
  name: 'Owner',
  role: Role.SUPER_ADMIN,
  customRoleId: null,
  status: UserStatus.ACTIVE,
  mustChangePassword: false,
};

describe('CatalogService (costPrice protection)', () => {
  it('strips costPrice from product list, detail, and variant lookup for users without products.view_cost', async () => {
    const prisma = {
      product: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'prod-1',
            name: 'Polo Shirt',
            variants: [
              { id: 'var-1', sku: 'SKU-1', costPrice: 450, sellingPrice: 950 },
            ],
          },
        ]),
        count: vi.fn().mockResolvedValue(1),
        findUnique: vi.fn().mockResolvedValue({
          id: 'prod-1',
          name: 'Polo Shirt',
          variants: [
            { id: 'var-1', sku: 'SKU-1', costPrice: 450, sellingPrice: 950 },
          ],
        }),
      },
      productVariant: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'var-1',
          sku: 'SKU-1',
          costPrice: 450,
          sellingPrice: 950,
        }),
      },
    };

    const permissionsService = {
      hasAllPermissions: vi.fn().mockResolvedValue(false),
    };

    const service = new CatalogService(
      prisma as never,
      permissionsService as never,
    );

    const listResult = await service.findAllProducts(
      { page: 1, limit: 20 },
      SALESMAN_USER,
    );
    expect(listResult.data[0].variants[0].costPrice).toBeUndefined();
    expect('costPrice' in listResult.data[0].variants[0]).toBe(false);

    const detailResult = await service.findOneProduct('prod-1', SALESMAN_USER);
    expect(detailResult.variants[0].costPrice).toBeUndefined();
    expect('costPrice' in detailResult.variants[0]).toBe(false);

    const lookupResult = await service.findVariantByCode(
      'SKU-1',
      SALESMAN_USER,
    );
    expect(lookupResult.costPrice).toBeUndefined();
    expect('costPrice' in lookupResult).toBe(false);
  });

  it('preserves costPrice for SUPER_ADMIN and users with products.view_cost', async () => {
    const prisma = {
      product: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'prod-1',
            name: 'Polo Shirt',
            variants: [
              { id: 'var-1', sku: 'SKU-1', costPrice: 450, sellingPrice: 950 },
            ],
          },
        ]),
        count: vi.fn().mockResolvedValue(1),
      },
      productVariant: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'var-1',
          sku: 'SKU-1',
          costPrice: 450,
          sellingPrice: 950,
        }),
      },
    };

    const permissionsService = {
      hasAllPermissions: vi.fn().mockResolvedValue(true),
    };

    const service = new CatalogService(
      prisma as never,
      permissionsService as never,
    );

    const adminList = await service.findAllProducts(
      { page: 1, limit: 20 },
      SUPER_ADMIN_USER,
    );
    expect(adminList.data[0].variants[0].costPrice).toBe(450);

    const managerLookup = await service.findVariantByCode('SKU-1', {
      ...SALESMAN_USER,
      id: 'user-manager',
    });
    expect(managerLookup.costPrice).toBe(450);
  });
});
