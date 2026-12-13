import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY } from '../../common/decorators/index.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  STANDARD_PERMISSIONS,
  STANDARD_PERMISSION_MAP,
} from './permissions.registry.js';
import { parsePermissionKey } from './permissions.utils.js';

export interface DiscoveredPermissionDefinition {
  key: string;
  module: string;
  label: string;
  description: string | null;
  isStandard: boolean;
}

@Injectable()
export class PermissionDiscoveryService implements OnModuleInit {
  private readonly logger = new Logger(PermissionDiscoveryService.name);

  constructor(
    private readonly discoveryService: DiscoveryService,
    private readonly metadataScanner: MetadataScanner,
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.syncPermissions();
  }

  /**
   * Scans all registered NestJS controllers and their prototype methods for
   * `@RequirePermissions(...)` metadata and returns deduplicated permission keys.
   */
  collectDiscoveredKeys(): string[] {
    const keys = new Set<string>();
    const controllers = this.discoveryService.getControllers();

    for (const wrapper of controllers) {
      const instance = wrapper.instance as Record<string, unknown> | undefined;
      const metatype = wrapper.metatype;
      if (!instance || !metatype) {
        continue;
      }

      const classPermissions = this.reflector.get<string[] | undefined>(
        PERMISSIONS_KEY,
        metatype,
      );
      if (Array.isArray(classPermissions)) {
        for (const key of classPermissions) {
          const trimmed = key.trim();
          if (trimmed) keys.add(trimmed);
        }
      }

      const prototype = Object.getPrototypeOf(instance) as Record<
        string,
        unknown
      > | null;
      if (!prototype) {
        continue;
      }

      const methodNames = this.metadataScanner.getAllMethodNames(prototype);
      for (const methodName of methodNames) {
        const methodRef = prototype[methodName];
        if (typeof methodRef !== 'function') {
          continue;
        }

        const methodPermissions = this.reflector.get<string[] | undefined>(
          PERMISSIONS_KEY,
          methodRef,
        );
        if (Array.isArray(methodPermissions)) {
          for (const key of methodPermissions) {
            const trimmed = key.trim();
            if (trimmed) keys.add(trimmed);
          }
        }
      }
    }

    return [...keys].sort((a, b) => a.localeCompare(b));
  }

  /**
   * Combines `@RequirePermissions(...)` metadata discovered from controllers
   * with the standard CartSync retail & core permissions registry.
   */
  collectAllPermissionDefinitions(): DiscoveredPermissionDefinition[] {
    const byKey = new Map<string, DiscoveredPermissionDefinition>();

    for (const standard of STANDARD_PERMISSIONS) {
      byKey.set(standard.key, {
        key: standard.key,
        module: standard.module,
        label: standard.label,
        description: standard.description,
        isStandard: true,
      });
    }

    for (const key of this.collectDiscoveredKeys()) {
      if (byKey.has(key)) {
        continue;
      }

      const standard = STANDARD_PERMISSION_MAP.get(key);
      if (standard) {
        byKey.set(key, {
          key: standard.key,
          module: standard.module,
          label: standard.label,
          description: standard.description,
          isStandard: true,
        });
        continue;
      }

      const parsed = parsePermissionKey(key);
      byKey.set(parsed.key, {
        key: parsed.key,
        module: parsed.module,
        label: parsed.label,
        description: null,
        isStandard: false,
      });
    }

    return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  }

  /**
   * Discovers all permission keys from controllers and standard retail registry,
   * then syncs missing or changed standard permissions into PostgreSQL while
   * preserving existing role assignments.
   */
  async syncPermissions(): Promise<{ discovered: number; keys: string[] }> {
    const definitions = this.collectAllPermissionDefinitions();

    if (definitions.length === 0) {
      this.logger.log('No permissions discovered');
      return { discovered: 0, keys: [] };
    }

    const existing = await this.prisma.permission.findMany({
      select: {
        key: true,
        module: true,
        label: true,
        description: true,
      },
    });

    const existingByKey = new Map(existing.map((row) => [row.key, row]));

    const toCreate = definitions.filter((def) => !existingByKey.has(def.key));
    const toUpdate = definitions.filter((def) => {
      if (!def.isStandard) return false;
      const current = existingByKey.get(def.key);
      if (!current) return false;
      return (
        current.module !== def.module ||
        current.label !== def.label ||
        current.description !== def.description
      );
    });

    if (toCreate.length > 0) {
      await this.prisma.permission.createMany({
        data: toCreate.map((def) => ({
          key: def.key,
          module: def.module,
          label: def.label,
          description: def.description,
        })),
        skipDuplicates: true,
      });
    }

    if (toUpdate.length > 0) {
      await Promise.all(
        toUpdate.map((def) =>
          this.prisma.permission.update({
            where: { key: def.key },
            data: {
              module: def.module,
              label: def.label,
              description: def.description,
            },
          }),
        ),
      );
    }

    const keys = definitions.map((def) => def.key);
    this.logger.log(
      `Synced ${keys.length} permission(s) into registry (created: ${toCreate.length}, updated: ${toUpdate.length})`,
    );

    return { discovered: keys.length, keys };
  }
}
