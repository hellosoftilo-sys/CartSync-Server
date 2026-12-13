import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PermissionEffect, Role } from '@prisma/client';
import type { PrismaService } from '../../database/prisma.service.js';
import { PermissionsService } from './permissions.service.js';

describe('PermissionsService', () => {
  describe('hasAllPermissions', () => {
    it('grants access via CustomRole unless explicitly overridden by DENY', async () => {
      const prisma = {
        user: {
          findUnique: vi.fn().mockResolvedValue({
            role: Role.USER,
            customRole: {
              permissions: [
                { permission: { key: 'sales.view' } },
                { permission: { key: 'sales.delete' } },
              ],
            },
            userPermissions: [
              {
                effect: PermissionEffect.DENY,
                permission: { key: 'sales.delete' },
              },
              {
                effect: PermissionEffect.ALLOW,
                permission: { key: 'reports.export' },
              },
            ],
          }),
        },
      } as unknown as PrismaService;

      const service = new PermissionsService(prisma);

      await expect(
        service.hasAllPermissions('u-1', ['sales.view', 'reports.export']),
      ).resolves.toBe(true);
      await expect(
        service.hasAllPermissions('u-1', ['sales.view', 'sales.delete']),
      ).resolves.toBe(false);
    });

    it('grants access via ALLOW override even without a customRole', async () => {
      const prisma = {
        user: {
          findUnique: vi.fn().mockResolvedValue({
            role: Role.USER,
            customRole: null,
            userPermissions: [
              {
                effect: PermissionEffect.ALLOW,
                permission: { key: 'users.view' },
              },
            ],
          }),
        },
      } as unknown as PrismaService;

      const service = new PermissionsService(prisma);

      await expect(
        service.hasAllPermissions('u-1', ['users.view']),
      ).resolves.toBe(true);
      await expect(
        service.hasAllPermissions('u-1', ['users.view', 'users.edit']),
      ).resolves.toBe(false);
    });
  });

  describe('getEffectivePermissions', () => {
    it('computes (rolePermissions U ALLOW) \\ DENY', async () => {
      const prisma = {
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'u-1',
            role: Role.USER,
            customRole: {
              id: 'role-1',
              name: 'Sales Rep',
              slug: 'sales-rep',
              permissions: [
                { permission: { key: 'sales.view' } },
                { permission: { key: 'sales.create' } },
                { permission: { key: 'sales.delete' } },
              ],
            },
            userPermissions: [
              {
                effect: PermissionEffect.DENY,
                permission: {
                  id: 'p-del',
                  key: 'sales.delete',
                  module: 'Sales',
                  label: 'Delete Sales',
                },
              },
              {
                effect: PermissionEffect.ALLOW,
                permission: {
                  id: 'p-rep',
                  key: 'reports.view',
                  module: 'Reports',
                  label: 'View Reports',
                },
              },
            ],
          }),
        },
      } as unknown as PrismaService;

      const service = new PermissionsService(prisma);
      const result = await service.getEffectivePermissions('u-1');

      expect(result.effectivePermissions).toEqual([
        'reports.view',
        'sales.create',
        'sales.view',
      ]);
      expect(result.rolePermissions).toEqual([
        'sales.create',
        'sales.delete',
        'sales.view',
      ]);
    });
  });

  describe('custom role management', () => {
    it('rejects duplicate role name or slug with ConflictException', async () => {
      const prisma = {
        customRole: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'r-1',
            name: 'Auditor',
            slug: 'auditor',
          }),
        },
      } as unknown as PrismaService;

      const service = new PermissionsService(prisma);
      await expect(service.createRole({ name: 'Auditor' })).rejects.toThrow(
        ConflictException,
      );
    });

    it('rejects unknown permissionKeys with BadRequestException', async () => {
      const prisma = {
        customRole: {
          findFirst: vi.fn().mockResolvedValue(null),
        },
        permission: {
          findMany: vi
            .fn()
            .mockResolvedValue([{ id: 'p-1', key: 'users.view' }]),
        },
      } as unknown as PrismaService;

      const service = new PermissionsService(prisma);
      await expect(
        service.createRole({
          name: 'Viewer',
          permissionKeys: ['users.view', 'nonexistent.action'],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('prevents deleting system roles', async () => {
      const prisma = {
        customRole: {
          findUnique: vi
            .fn()
            .mockResolvedValue({ id: 'r-sys', isSystem: true }),
          delete: vi.fn(),
        },
      } as unknown as PrismaService;

      const service = new PermissionsService(prisma);
      await expect(service.deleteRole('r-sys')).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('listPermissions', () => {
    it('triggers discovery sync when permission registry is empty and returns grouped modules', async () => {
      const syncedItems = [
        {
          id: 'p-1',
          key: 'pos.checkout',
          module: 'POS & Register',
          label: 'POS Checkout',
          description: 'Process POS sales, checkouts, and cash shifts',
        },
        {
          id: 'p-2',
          key: 'orders.view',
          module: 'Sales & Orders',
          label: 'View Orders',
          description: 'View orders, invoices, and sales history',
        },
      ];

      const findMany = vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(syncedItems);
      const prisma = {
        permission: { findMany },
      } as unknown as PrismaService;

      const permissionDiscovery = {
        syncPermissions: vi.fn().mockResolvedValue({
          discovered: 2,
          keys: ['pos.checkout', 'orders.view'],
        }),
      };

      const service = new PermissionsService(
        prisma,
        permissionDiscovery as never,
      );

      const result = await service.listPermissions({});

      expect(permissionDiscovery.syncPermissions).toHaveBeenCalledTimes(1);
      expect(findMany).toHaveBeenCalledTimes(2);
      expect(result).toEqual({
        items: syncedItems,
        modules: ['POS & Register', 'Sales & Orders'],
        total: 2,
      });
    });
  });
});
