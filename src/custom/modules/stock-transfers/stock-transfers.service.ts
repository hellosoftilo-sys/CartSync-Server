import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Prisma, StockMovementType, TransferStatus } from '@prisma/client';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { StorefrontService } from '../../../core/modules/storefront/storefront.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import {
  CreateStockTransferDto,
  QueryStockTransfersDto,
} from './dto/stock-transfers.dto.js';

@Injectable()
export class StockTransfersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    @Optional() private readonly storefrontService?: StorefrontService,
  ) {}

  private generateTransferNo(): string {
    const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const suffix = randomBytes(3).toString('hex').toUpperCase();
    return `TRF-${datePart}-${suffix}`;
  }

  async create(dto: CreateStockTransferDto, actorId?: string) {
    if (dto.fromBranchId === dto.toBranchId) {
      throw new BadRequestException(
        'Source and destination branches must be different',
      );
    }

    const [fromBranch, toBranch] = await Promise.all([
      this.prisma.branch.findUnique({ where: { id: dto.fromBranchId } }),
      this.prisma.branch.findUnique({ where: { id: dto.toBranchId } }),
    ]);

    if (!fromBranch) {
      throw new NotFoundException(
        `Source branch "${dto.fromBranchId}" not found`,
      );
    }
    if (!toBranch) {
      throw new NotFoundException(
        `Destination branch "${dto.toBranchId}" not found`,
      );
    }

    return this.prisma.stockTransfer.create({
      data: {
        transferNo: this.generateTransferNo(),
        fromBranchId: dto.fromBranchId,
        toBranchId: dto.toBranchId,
        note: dto.note,
        createdById: actorId,
        items: {
          create: dto.items.map((item) => ({
            variantId: item.variantId,
            quantity: item.quantity,
          })),
        },
      },
      include: {
        fromBranch: { select: { id: true, name: true, code: true } },
        toBranch: { select: { id: true, name: true, code: true } },
        items: {
          include: {
            variant: { select: { id: true, sku: true, name: true } },
          },
        },
      },
    });
  }

  async findAll(query: QueryStockTransfersDto) {
    const { page, limit, search, fromBranchId, toBranchId, status } = query;
    const where: Prisma.StockTransferWhereInput = {};
    if (fromBranchId) where.fromBranchId = fromBranchId;
    if (toBranchId) where.toBranchId = toBranchId;
    if (status) where.status = status;
    if (search) {
      where.transferNo = { contains: search, mode: 'insensitive' };
    }

    const [data, total] = await Promise.all([
      this.prisma.stockTransfer.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          fromBranch: { select: { id: true, name: true, code: true } },
          toBranch: { select: { id: true, name: true, code: true } },
          _count: { select: { items: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.stockTransfer.count({ where }),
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

  async findOne(id: string) {
    const transfer = await this.prisma.stockTransfer.findUnique({
      where: { id },
      include: {
        fromBranch: { select: { id: true, name: true, code: true } },
        toBranch: { select: { id: true, name: true, code: true } },
        items: {
          include: {
            variant: {
              select: {
                id: true,
                sku: true,
                barcode: true,
                name: true,
                product: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });
    if (!transfer) {
      throw new NotFoundException(`Stock transfer "${id}" not found`);
    }
    return transfer;
  }

  async dispatch(id: string, actorId?: string) {
    const result = await this.prisma.$transaction(
      async (tx) => {
        const transfer = await tx.stockTransfer.findUnique({
          where: { id },
          include: { items: true },
        });
        if (!transfer) {
          throw new NotFoundException(`Stock transfer "${id}" not found`);
        }
        if (transfer.status !== TransferStatus.PENDING) {
          throw new BadRequestException(
            `Only PENDING transfers can be dispatched (current status: ${transfer.status})`,
          );
        }

        for (const item of transfer.items) {
          await this.inventoryService.applyMovementInTx(tx, {
            branchId: transfer.fromBranchId,
            variantId: item.variantId,
            type: StockMovementType.TRANSFER_OUT,
            quantity: item.quantity,
            referenceId: transfer.transferNo,
            note: `Transfer dispatched to branch ${transfer.toBranchId}`,
            createdById: actorId,
          });
        }

        return tx.stockTransfer.update({
          where: { id },
          data: { status: TransferStatus.IN_TRANSIT },
          include: { items: true },
        });
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
    this.storefrontService?.clearCatalogCache();
    return result;
  }

  async receive(id: string, actorId?: string) {
    const result = await this.prisma.$transaction(
      async (tx) => {
        const transfer = await tx.stockTransfer.findUnique({
          where: { id },
          include: { items: true },
        });
        if (!transfer) {
          throw new NotFoundException(`Stock transfer "${id}" not found`);
        }
        if (transfer.status !== TransferStatus.IN_TRANSIT) {
          throw new BadRequestException(
            `Only IN_TRANSIT transfers can be received (current status: ${transfer.status})`,
          );
        }

        for (const item of transfer.items) {
          await this.inventoryService.applyMovementInTx(tx, {
            branchId: transfer.toBranchId,
            variantId: item.variantId,
            type: StockMovementType.TRANSFER_IN,
            quantity: item.quantity,
            referenceId: transfer.transferNo,
            note: `Transfer received from branch ${transfer.fromBranchId}`,
            createdById: actorId,
          });
        }

        return tx.stockTransfer.update({
          where: { id },
          data: { status: TransferStatus.RECEIVED },
          include: { items: true },
        });
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
    this.storefrontService?.clearCatalogCache();
    return result;
  }

  async cancel(id: string, actorId?: string) {
    const result = await this.prisma.$transaction(
      async (tx) => {
        const transfer = await tx.stockTransfer.findUnique({
          where: { id },
          include: { items: true },
        });
        if (!transfer) {
          throw new NotFoundException(`Stock transfer "${id}" not found`);
        }
        if (
          transfer.status === TransferStatus.RECEIVED ||
          transfer.status === TransferStatus.CANCELLED
        ) {
          throw new BadRequestException(
            `Cannot cancel transfer with status ${transfer.status}`,
          );
        }

        // If already dispatched, restore stock back to source branch
        if (transfer.status === TransferStatus.IN_TRANSIT) {
          for (const item of transfer.items) {
            await this.inventoryService.applyMovementInTx(tx, {
              branchId: transfer.fromBranchId,
              variantId: item.variantId,
              type: StockMovementType.TRANSFER_IN,
              quantity: item.quantity,
              referenceId: transfer.transferNo,
              note: `Transfer ${transfer.transferNo} cancelled; stock returned`,
              createdById: actorId,
            });
          }
        }

        return tx.stockTransfer.update({
          where: { id },
          data: { status: TransferStatus.CANCELLED },
          include: { items: true },
        });
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
    this.storefrontService?.clearCatalogCache();
    return result;
  }
}
