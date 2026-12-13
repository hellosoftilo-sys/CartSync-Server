import { Controller, Get } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { RequirePermissions } from '../../common/decorators/index.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { PermissionDiscoveryService } from './permission-discovery.service.js';
import { STANDARD_PERMISSIONS } from './permissions.registry.js';
import { parsePermissionKey, slugifyRoleName } from './permissions.utils.js';

@Controller('sample-orders')
@RequirePermissions('orders.access')
class SampleOrdersController {
  @Get()
  @RequirePermissions('orders.view', 'orders.list')
  findAll() {
    return [];
  }

  @Get('export')
  @RequirePermissions('orders.export', 'orders.view')
  exportOrders() {
    return [];
  }
}

@Controller('health-check')
class PlainController {
  @Get()
  ping() {
    return 'ok';
  }
}

describe('permissions.utils', () => {
  it('parses module.action keys into module and label', () => {
    expect(parsePermissionKey('users.view')).toEqual({
      key: 'users.view',
      module: 'Users',
      label: 'View Users',
    });

    expect(parsePermissionKey('sales.create')).toEqual({
      key: 'sales.create',
      module: 'Sales',
      label: 'Create Sales',
    });

    expect(parsePermissionKey('audit_logs.bulk-delete')).toEqual({
      key: 'audit_logs.bulk-delete',
      module: 'Audit Logs',
      label: 'Bulk Delete Audit Logs',
    });

    expect(parsePermissionKey('dashboard')).toEqual({
      key: 'dashboard',
      module: 'General',
      label: 'Dashboard',
    });
  });

  it('slugifies role names cleanly', () => {
    expect(slugifyRoleName('Sales Manager')).toBe('sales-manager');
    expect(slugifyRoleName('  QA & Support Lead!  ')).toBe('qa-support-lead');
  });
});

describe('PermissionDiscoveryService', () => {
  it('discovers and deduplicates class and method @RequirePermissions keys and merges standard permissions on upsert', async () => {
    const ordersInstance = new SampleOrdersController();
    const plainInstance = new PlainController();

    const discoveryService = {
      getControllers: () => [
        { instance: ordersInstance, metatype: SampleOrdersController },
        { instance: plainInstance, metatype: PlainController },
        { instance: undefined, metatype: undefined },
      ],
    } as unknown as DiscoveryService;

    const findMany = vi.fn(async () => [
      {
        key: 'products.view_cost',
        module: 'Products & Catalog',
        label: 'Old Label',
        description: 'Old description',
      },
      {
        key: 'orders.view',
        module: 'Sales & Orders',
        label: 'View Orders',
        description: 'View orders, invoices, and sales history',
      },
    ]);
    const createMany = vi.fn(async ({ data }: { data: unknown[] }) => ({
      count: data.length,
    }));
    const update = vi.fn(async (args: unknown) => args);
    const prisma = {
      permission: { findMany, createMany, update },
    } as unknown as PrismaService;

    const service = new PermissionDiscoveryService(
      discoveryService,
      new MetadataScanner(),
      new Reflector(),
      prisma,
    );

    const result = await service.syncPermissions();

    expect(service.collectDiscoveredKeys()).toEqual([
      'orders.access',
      'orders.export',
      'orders.list',
      'orders.view',
    ]);
    // Standard permissions + 3 extra discovered keys (orders.view is already in STANDARD_PERMISSIONS)
    expect(result.discovered).toBe(STANDARD_PERMISSIONS.length + 3);
    expect(result.keys).toEqual(
      expect.arrayContaining([
        'orders.access',
        'orders.export',
        'orders.list',
        'orders.view',
        'pos.checkout',
        'pos.apply_discount',
        'orders.manage',
        'products.view',
        'products.manage',
        'products.view_cost',
        'inventory.view',
        'inventory.adjust',
        'customers.view',
        'customers.manage',
        'branches.view',
        'branches.manage',
        'analytics.view_profit',
        'users.view',
        'users.manage',
        'roles.manage',
        'settings.manage',
      ]),
    );
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        {
          key: 'orders.export',
          module: 'Orders',
          label: 'Export Orders',
          description: null,
        },
      ]),
      skipDuplicates: true,
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { key: 'products.view_cost' },
      data: {
        module: 'Products & Catalog',
        label: 'View Cost Price',
        description: 'View garment purchase and cost prices',
      },
    });
  });

  it('still syncs standard CartSync permissions when controllers have no @RequirePermissions metadata and skips writes when up to date', async () => {
    const discoveryService = {
      getControllers: () => [
        { instance: new PlainController(), metatype: PlainController },
      ],
    } as unknown as DiscoveryService;

    const findMany = vi.fn(async () =>
      STANDARD_PERMISSIONS.map((p) => ({
        key: p.key,
        module: p.module,
        label: p.label,
        description: p.description,
      })),
    );
    const createMany = vi.fn();
    const update = vi.fn();
    const prisma = {
      permission: { findMany, createMany, update },
    } as unknown as PrismaService;

    const service = new PermissionDiscoveryService(
      discoveryService,
      new MetadataScanner(),
      new Reflector(),
      prisma,
    );

    expect(service.collectDiscoveredKeys()).toEqual([]);

    const result = await service.onModuleInit();

    expect(result).toBeUndefined();
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(createMany).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
