import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { StorefrontService } from '../../../core/modules/storefront/storefront.service.js';
import {
  CreateBranchDto,
  QueryBranchesDto,
  UpdateBranchDto,
} from './dto/branches.dto.js';

@Injectable()
export class BranchesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly storefrontService?: StorefrontService,
  ) {}

  async create(dto: CreateBranchDto) {
    const code = dto.code.trim().toUpperCase();
    const existing = await this.prisma.branch.findUnique({ where: { code } });
    if (existing) {
      throw new ConflictException(`Branch with code "${code}" already exists`);
    }

    return this.prisma.branch.create({
      data: {
        name: dto.name.trim(),
        code,
        type: dto.type,
        phone: dto.phone,
        address: dto.address,
        isOnlineFulfillment: dto.isOnlineFulfillment,
        isActive: dto.isActive,
      },
    });
  }

  async findAll(query: QueryBranchesDto) {
    const { page, limit, search, type, isActive, isOnlineFulfillment } = query;
    const where: Prisma.BranchWhereInput = {};

    if (type !== undefined) where.type = type;
    if (isActive !== undefined) where.isActive = isActive;
    if (isOnlineFulfillment !== undefined) {
      where.isOnlineFulfillment = isOnlineFulfillment;
    }
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { code: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.branch.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.branch.count({ where }),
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
    const branch = await this.prisma.branch.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            inventories: true,
            users: true,
          },
        },
      },
    });
    if (!branch) {
      throw new NotFoundException(`Branch "${id}" not found`);
    }
    return branch;
  }

  async update(id: string, dto: UpdateBranchDto) {
    await this.findOne(id);

    let code: string | undefined;
    if (dto.code !== undefined) {
      code = dto.code.trim().toUpperCase();
      const conflict = await this.prisma.branch.findFirst({
        where: { code, NOT: { id } },
      });
      if (conflict) {
        throw new ConflictException(
          `Branch with code "${code}" already exists`,
        );
      }
    }

    const updated = await this.prisma.branch.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        code,
        type: dto.type,
        phone: dto.phone,
        address: dto.address,
        isOnlineFulfillment: dto.isOnlineFulfillment,
        isActive: dto.isActive,
      },
    });
    this.storefrontService?.clearCatalogCache();
    return updated;
  }

  async remove(id: string) {
    await this.findOne(id);
    const updated = await this.prisma.branch.update({
      where: { id },
      data: { isActive: false },
    });
    this.storefrontService?.clearCatalogCache();
    return updated;
  }
}
