import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, Role, StockMovementType } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/common/decorators/index.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { PermissionsService } from '../../../core/modules/permissions/permissions.service.js';
import { StorefrontService } from '../../../core/modules/storefront/storefront.service.js';
import {
  QueryInventoryDto,
  QueryStockLedgerDto,
  RecordStockMovementDto,
} from './dto/inventory.dto.js';

export interface ApplyMovementInput {
  branchId: string;
  variantId: string;
  type: StockMovementType;
  quantity: number;
  referenceId?: string;
  note?: string;
  createdById?: string;
  allowNegativeStock?: boolean;
}

const INVENTORY_RELATION_INCLUDE = {
  branch: { select: { id: true, name: true, code: true, type: true } },
  variant: {
    include: {
      product: {
        select: { id: true, name: true, slug: true, thumbnailUrl: true },
      },
    },
  },
} as const;

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly permissionsService: PermissionsService,
    @Optional() private readonly storefrontService?: StorefrontService,
  ) {}

  private async canViewCostPrice(user?: AuthenticatedUser): Promise<boolean> {
    if (!user) return false;
    if (user.role === Role.SUPER_ADMIN) return true;
    return this.permissionsService.hasAllPermissions(user.id, [
      'products.view_cost',
    ]);
  }

  /**
   * Apply a single stock movement inside an existing Prisma transaction,
   * updating `BranchInventory` and appending an immutable `StockLedger` row.
   */
  async applyMovementInTx(
    tx: Prisma.TransactionClient,
    input: ApplyMovementInput,
  ) {
    const {
      branchId,
      variantId,
      type,
      quantity,
      referenceId,
      note,
      createdById,
    } = input;

    if (quantity === 0) {
      throw new BadRequestException('Stock movement quantity cannot be zero');
    }
    if (type !== StockMovementType.ADJUSTMENT && quantity < 0) {
      throw new BadRequestException(
        `Quantity must be positive for ${type}; direction is determined by movement type`,
      );
    }

    const [branch, variant] = await Promise.all([
      tx.branch.findUnique({ where: { id: branchId }, select: { id: true } }),
      tx.productVariant.findUnique({
        where: { id: variantId },
        select: { id: true },
      }),
    ]);

    if (!branch) throw new NotFoundException(`Branch "${branchId}" not found`);
    if (!variant)
      throw new NotFoundException(`Variant "${variantId}" not found`);

    const inventory = await tx.branchInventory.upsert({
      where: { branchId_variantId: { branchId, variantId } },
      create: { branchId, variantId, stockQty: 0, reservedQty: 0 },
      update: {},
    });

    const available = inventory.stockQty - inventory.reservedQty;
    let nextStockQty = inventory.stockQty;
    let nextReservedQty = inventory.reservedQty;
    let ledgerQuantity = quantity;

    switch (type) {
      case StockMovementType.PURCHASE:
      case StockMovementType.ONLINE_RETURN:
      case StockMovementType.TRANSFER_IN:
      case StockMovementType.RETURN_IN:
      case StockMovementType.EXCHANGE_IN:
        nextStockQty += quantity;
        break;

      case StockMovementType.POS_SALE:
      case StockMovementType.TRANSFER_OUT:
      case StockMovementType.EXCHANGE_OUT:
        if (available < quantity) {
          if (type === StockMovementType.POS_SALE && input.allowNegativeStock) {
            this.logger.warn(
              `Negative stock on offline POS sync: branch=${branchId}, variant=${variantId}, available=${available}, requested=${quantity}, resultingStock=${inventory.stockQty - quantity}, ref=${referenceId ?? 'N/A'}`,
            );
          } else {
            throw new BadRequestException(
              `Insufficient available stock in branch "${branchId}" (available: ${available}, requested: ${quantity})`,
            );
          }
        }
        nextStockQty -= quantity;
        ledgerQuantity = -quantity;
        break;

      case StockMovementType.ONLINE_RESERVE:
        if (available < quantity) {
          throw new BadRequestException(
            `Insufficient available stock to reserve (available: ${available}, requested: ${quantity})`,
          );
        }
        nextReservedQty += quantity;
        ledgerQuantity = -quantity;
        break;

      case StockMovementType.ONLINE_RELEASE:
        if (inventory.reservedQty < quantity) {
          throw new BadRequestException(
            `Cannot release ${quantity} units; only ${inventory.reservedQty} reserved`,
          );
        }
        nextReservedQty -= quantity;
        ledgerQuantity = quantity;
        break;

      case StockMovementType.ONLINE_FULFILL:
        if (inventory.reservedQty < quantity || inventory.stockQty < quantity) {
          throw new BadRequestException(
            `Cannot fulfill ${quantity} units (on-hand: ${inventory.stockQty}, reserved: ${inventory.reservedQty})`,
          );
        }
        nextStockQty -= quantity;
        nextReservedQty -= quantity;
        ledgerQuantity = -quantity;
        break;

      case StockMovementType.ADJUSTMENT:
        if (inventory.stockQty + quantity < inventory.reservedQty) {
          throw new BadRequestException(
            `Adjustment would drop on-hand stock below reserved quantity (${inventory.reservedQty})`,
          );
        }
        nextStockQty += quantity;
        ledgerQuantity = quantity;
        break;
    }

    const updatedInventory = await tx.branchInventory.update({
      where: { id: inventory.id },
      data: {
        stockQty: nextStockQty,
        reservedQty: nextReservedQty,
      },
    });

    const ledger = await tx.stockLedger.create({
      data: {
        branchId,
        variantId,
        type,
        quantity: ledgerQuantity,
        balanceAfter: updatedInventory.stockQty,
        referenceId,
        note,
        createdById,
      },
    });

    return {
      inventory: {
        ...updatedInventory,
        availableQty: updatedInventory.stockQty - updatedInventory.reservedQty,
      },
      ledger,
    };
  }

  async recordMovement(dto: RecordStockMovementDto, actorId?: string) {
    const result = await this.prisma.$transaction(
      (tx) =>
        this.applyMovementInTx(tx, {
          ...dto,
          createdById: actorId,
        }),
      { maxWait: 10_000, timeout: 20_000 },
    );
    this.storefrontService?.clearCatalogCache();
    return result;
  }

  async findAllInventory(query: QueryInventoryDto, user?: AuthenticatedUser) {
    const { page, limit, search, branchId, variantId, lowStockOnly } = query;
    const where: Prisma.BranchInventoryWhereInput = {};

    if (branchId) where.branchId = branchId;
    if (variantId) where.variantId = variantId;
    if (search) {
      where.variant = {
        OR: [
          { sku: { contains: search, mode: 'insensitive' } },
          { barcode: { contains: search, mode: 'insensitive' } },
          { product: { name: { contains: search, mode: 'insensitive' } } },
        ],
      };
    }

    const rows = await this.prisma.branchInventory.findMany({
      where,
      include: INVENTORY_RELATION_INCLUDE,
      orderBy: { updatedAt: 'desc' },
    });

    const enriched = rows.map((row) => {
      const stockQty = Number(row.stockQty);
      const reservedQty = Number(row.reservedQty);
      return {
        ...row,
        stockQty,
        reservedQty,
        availableQty: stockQty - reservedQty,
        isLowStock: stockQty <= row.lowStockAlert,
      };
    });

    const filtered = lowStockOnly
      ? enriched.filter((item) => item.isLowStock)
      : enriched;

    const canViewCost = await this.canViewCostPrice(user);

    const total = filtered.length;
    const start = (page - 1) * limit;
    const data = filtered.slice(start, start + limit).map((row) => {
      if (canViewCost || !row.variant) return row;
      const sanitizedVariant = { ...row.variant } as { costPrice?: unknown };
      delete sanitizedVariant.costPrice;
      return {
        ...row,
        variant: sanitizedVariant,
      };
    });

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

  async getOnlineAvailableStock(variantId: string) {
    const variant = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
      select: { id: true, sku: true, name: true },
    });
    if (!variant) {
      throw new NotFoundException(`Variant "${variantId}" not found`);
    }

    const inventories = await this.prisma.branchInventory.findMany({
      where: {
        variantId,
        branch: { isActive: true, isOnlineFulfillment: true },
      },
      include: {
        branch: { select: { id: true, name: true, code: true } },
      },
    });

    const branches = inventories.map((inv) => ({
      branchId: inv.branch.id,
      branchName: inv.branch.name,
      branchCode: inv.branch.code,
      stockQty: inv.stockQty,
      reservedQty: inv.reservedQty,
      availableQty: Math.max(0, inv.stockQty - inv.reservedQty),
    }));

    const totalOnlineAvailable = branches.reduce(
      (sum, b) => sum + b.availableQty,
      0,
    );

    return {
      variant,
      totalOnlineAvailable,
      branches,
    };
  }

  async updateLowStockAlert(
    branchId: string,
    variantId: string,
    lowStockAlert: number,
  ) {
    const existing = await this.prisma.branchInventory.findUnique({
      where: { branchId_variantId: { branchId, variantId } },
    });
    if (!existing) {
      throw new NotFoundException(
        `Inventory record not found for branch "${branchId}" and variant "${variantId}"`,
      );
    }

    return this.prisma.branchInventory.update({
      where: { id: existing.id },
      data: { lowStockAlert },
    });
  }

  async findLedger(query: QueryStockLedgerDto) {
    const { page, limit, branchId, variantId, type } = query;
    const where: Prisma.StockLedgerWhereInput = {};
    if (branchId) where.branchId = branchId;
    if (variantId) where.variantId = variantId;
    if (type) where.type = type;

    const [data, total] = await Promise.all([
      this.prisma.stockLedger.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        include: INVENTORY_RELATION_INCLUDE,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.stockLedger.count({ where }),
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
