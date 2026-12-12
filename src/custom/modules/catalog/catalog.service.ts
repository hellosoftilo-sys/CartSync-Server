import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '../../../generated/prisma/client.js';
import type { AuthenticatedUser } from '../../../core/common/decorators/index.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { PermissionsService } from '../../../core/modules/permissions/permissions.service.js';
import { toSlug } from '../../common/utils/slug.util.js';
import {
  CreateBrandDto,
  CreateCategoryDto,
  CreateProductDto,
  CreateProductVariantDto,
  QueryProductsDto,
  UpdateBrandDto,
  UpdateCategoryDto,
  UpdateProductDto,
  UpdateProductVariantDto,
} from './dto/catalog.dto.js';
import { generateUniqueBarcode } from './utils/barcode.util.js';

@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissionsService: PermissionsService,
  ) {}

  private async canViewCostPrice(user?: AuthenticatedUser): Promise<boolean> {
    if (!user) return false;
    if (user.role === Role.SUPER_ADMIN) return true;
    return this.permissionsService.hasAllPermissions(user.id, [
      'products.view_cost',
    ]);
  }

  private sanitizeVariantCostPrice<T extends { costPrice?: unknown }>(
    variant: T,
    canViewCost: boolean,
  ): T {
    if (canViewCost) return variant;
    const sanitized = { ...variant };
    delete sanitized.costPrice;
    return sanitized;
  }

  // =========================================================================
  // Categories
  // =========================================================================

  async createCategory(dto: CreateCategoryDto) {
    const slug = toSlug(dto.slug ?? dto.name);
    const existing = await this.prisma.category.findUnique({ where: { slug } });
    if (existing) {
      throw new ConflictException(`Category slug "${slug}" already exists`);
    }

    if (dto.parentId) {
      const parent = await this.prisma.category.findUnique({
        where: { id: dto.parentId },
      });
      if (!parent) {
        throw new NotFoundException(`Parent category "${dto.parentId}" not found`);
      }
    }

    return this.prisma.category.create({
      data: {
        name: dto.name.trim(),
        slug,
        parentId: dto.parentId,
        isActive: dto.isActive,
      },
    });
  }

  async findAllCategories(includeInactive = false) {
    return this.prisma.category.findMany({
      where: includeInactive ? undefined : { isActive: true },
      include: {
        children: {
          where: includeInactive ? undefined : { isActive: true },
          orderBy: { name: 'asc' },
        },
        _count: { select: { products: true } },
      },
      orderBy: { name: 'asc' },
    });
  }

  async updateCategory(id: string, dto: UpdateCategoryDto) {
    const existing = await this.prisma.category.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Category "${id}" not found`);
    }

    if (dto.parentId === id) {
      throw new BadRequestException('Category cannot be its own parent');
    }

    const slug = dto.slug
      ? toSlug(dto.slug)
      : dto.name
        ? toSlug(dto.name)
        : undefined;

    if (slug) {
      const conflict = await this.prisma.category.findFirst({
        where: { slug, NOT: { id } },
      });
      if (conflict) {
        throw new ConflictException(`Category slug "${slug}" already exists`);
      }
    }

    return this.prisma.category.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        slug,
        parentId: dto.parentId,
        isActive: dto.isActive,
      },
    });
  }

  // =========================================================================
  // Brands
  // =========================================================================

  async createBrand(dto: CreateBrandDto) {
    const name = dto.name.trim();
    const slug = toSlug(dto.slug ?? name);
    const conflict = await this.prisma.brand.findFirst({
      where: { OR: [{ name }, { slug }] },
    });
    if (conflict) {
      throw new ConflictException(`Brand "${name}" or slug "${slug}" already exists`);
    }

    return this.prisma.brand.create({
      data: { name, slug, logoUrl: dto.logoUrl },
    });
  }

  async findAllBrands() {
    return this.prisma.brand.findMany({
      include: { _count: { select: { products: true } } },
      orderBy: { name: 'asc' },
    });
  }

  async updateBrand(id: string, dto: UpdateBrandDto) {
    const existing = await this.prisma.brand.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Brand "${id}" not found`);
    }

    const name = dto.name?.trim();
    const slug = dto.slug ? toSlug(dto.slug) : name ? toSlug(name) : undefined;

    if (name || slug) {
      const conflict = await this.prisma.brand.findFirst({
        where: {
          NOT: { id },
          OR: [
            ...(name ? [{ name }] : []),
            ...(slug ? [{ slug }] : []),
          ],
        },
      });
      if (conflict) {
        throw new ConflictException('Brand name or slug already exists');
      }
    }

    return this.prisma.brand.update({
      where: { id },
      data: { name, slug, logoUrl: dto.logoUrl },
    });
  }

  // =========================================================================
  // Products & Variants
  // =========================================================================

  async createProduct(dto: CreateProductDto) {
    const slug = toSlug(dto.slug ?? dto.name);
    const existing = await this.prisma.product.findUnique({ where: { slug } });
    if (existing) {
      throw new ConflictException(`Product slug "${slug}" already exists`);
    }

    const variantsData: Prisma.ProductVariantCreateWithoutProductInput[] = [];
    if (dto.variants && dto.variants.length > 0) {
      for (const variant of dto.variants) {
        const barcode =
          variant.barcode?.trim() || (await generateUniqueBarcode(this.prisma));
        variantsData.push({
          name: variant.name?.trim() ?? 'Default',
          sku: variant.sku.trim(),
          barcode,
          costPrice: variant.costPrice,
          sellingPrice: variant.sellingPrice,
          discountPrice: variant.discountPrice,
          attributes: variant.attributes as Prisma.InputJsonValue | undefined,
        });
      }
    }

    return this.prisma.product.create({
      data: {
        name: dto.name.trim(),
        slug,
        description: dto.description,
        categoryId: dto.categoryId,
        brandId: dto.brandId,
        thumbnailUrl: dto.thumbnailUrl,
        galleryUrls: dto.galleryUrls ?? [],
        isOnlineVisible: dto.isOnlineVisible,
        isActive: dto.isActive,
        variants: variantsData.length > 0 ? { create: variantsData } : undefined,
      },
      include: {
        category: true,
        brand: true,
        variants: true,
      },
    });
  }

  async findAllProducts(query: QueryProductsDto, user?: AuthenticatedUser) {
    const {
      page,
      limit,
      search,
      categoryId,
      brandId,
      isOnlineVisible,
      isActive,
    } = query;

    const where: Prisma.ProductWhereInput = {};
    if (categoryId) where.categoryId = categoryId;
    if (brandId) where.brandId = brandId;
    if (isOnlineVisible !== undefined) where.isOnlineVisible = isOnlineVisible;
    if (isActive !== undefined) where.isActive = isActive;
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { slug: { contains: search, mode: 'insensitive' } },
        {
          variants: {
            some: {
              OR: [
                { sku: { contains: search, mode: 'insensitive' } },
                { barcode: { contains: search, mode: 'insensitive' } },
              ],
            },
          },
        },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          category: { select: { id: true, name: true, slug: true } },
          brand: { select: { id: true, name: true, slug: true } },
          variants: {
            include: {
              inventories: {
                select: { branchId: true, stockQty: true, reservedQty: true },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.product.count({ where }),
    ]);

    const canViewCost = await this.canViewCostPrice(user);
    const sanitizedData = data.map((product) => ({
      ...product,
      variants: product.variants.map((variant) =>
        this.sanitizeVariantCostPrice(variant, canViewCost),
      ),
    }));

    return {
      data: sanitizedData,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOneProduct(id: string, user?: AuthenticatedUser) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        category: true,
        brand: true,
        variants: {
          include: {
            inventories: {
              include: {
                branch: {
                  select: {
                    id: true,
                    name: true,
                    code: true,
                    type: true,
                    isOnlineFulfillment: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!product) {
      throw new NotFoundException(`Product "${id}" not found`);
    }
    const canViewCost = await this.canViewCostPrice(user);
    return {
      ...product,
      variants: product.variants.map((variant) =>
        this.sanitizeVariantCostPrice(variant, canViewCost),
      ),
    };
  }

  async updateProduct(id: string, dto: UpdateProductDto) {
    await this.findOneProduct(id);

    const slug = dto.slug
      ? toSlug(dto.slug)
      : dto.name
        ? toSlug(dto.name)
        : undefined;

    if (slug) {
      const conflict = await this.prisma.product.findFirst({
        where: { slug, NOT: { id } },
      });
      if (conflict) {
        throw new ConflictException(`Product slug "${slug}" already exists`);
      }
    }

    return this.prisma.product.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        slug,
        description: dto.description,
        categoryId: dto.categoryId,
        brandId: dto.brandId,
        thumbnailUrl: dto.thumbnailUrl,
        galleryUrls: dto.galleryUrls,
        isOnlineVisible: dto.isOnlineVisible,
        isActive: dto.isActive,
      },
      include: { category: true, brand: true, variants: true },
    });
  }

  async removeProduct(id: string) {
    await this.findOneProduct(id);
    return this.prisma.product.update({
      where: { id },
      data: { isActive: false, isOnlineVisible: false },
    });
  }

  async addVariant(productId: string, dto: CreateProductVariantDto) {
    await this.findOneProduct(productId);
    const sku = dto.sku.trim();
    const barcode =
      dto.barcode?.trim() || (await generateUniqueBarcode(this.prisma));

    const conflict = await this.prisma.productVariant.findFirst({
      where: { OR: [{ sku }, { barcode }] },
    });
    if (conflict) {
      throw new ConflictException('Variant SKU or barcode already exists');
    }

    return this.prisma.productVariant.create({
      data: {
        productId,
        name: dto.name?.trim() ?? 'Default',
        sku,
        barcode,
        costPrice: dto.costPrice,
        sellingPrice: dto.sellingPrice,
        discountPrice: dto.discountPrice,
        attributes: dto.attributes as Prisma.InputJsonValue | undefined,
      },
    });
  }

  async updateVariant(variantId: string, dto: UpdateProductVariantDto) {
    const existing = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
    });
    if (!existing) {
      throw new NotFoundException(`Variant "${variantId}" not found`);
    }

    const sku = dto.sku?.trim();
    const barcode = dto.barcode?.trim();
    if (sku || barcode) {
      const conflict = await this.prisma.productVariant.findFirst({
        where: {
          NOT: { id: variantId },
          OR: [
            ...(sku ? [{ sku }] : []),
            ...(barcode ? [{ barcode }] : []),
          ],
        },
      });
      if (conflict) {
        throw new ConflictException('Variant SKU or barcode already exists');
      }
    }

    return this.prisma.productVariant.update({
      where: { id: variantId },
      data: {
        name: dto.name?.trim(),
        sku,
        barcode,
        costPrice: dto.costPrice,
        sellingPrice: dto.sellingPrice,
        discountPrice: dto.discountPrice,
        attributes:
          dto.attributes === null
            ? Prisma.JsonNull
            : (dto.attributes as Prisma.InputJsonValue | undefined),
      },
    });
  }

  async findVariantByCode(code: string, user?: AuthenticatedUser) {
    const normalized = code.trim();
    const variant = await this.prisma.productVariant.findFirst({
      where: { OR: [{ barcode: normalized }, { sku: normalized }] },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            slug: true,
            thumbnailUrl: true,
            isActive: true,
          },
        },
        inventories: {
          include: {
            branch: { select: { id: true, name: true, code: true } },
          },
        },
      },
    });
    if (!variant) {
      throw new NotFoundException(`Variant with code "${normalized}" not found`);
    }
    const canViewCost = await this.canViewCostPrice(user);
    return this.sanitizeVariantCostPrice(variant, canViewCost);
  }

  // =========================================================================
  // Public Storefront Catalog (Aggregated Online Available Stock)
  // =========================================================================

  async findStorefrontProducts(query: QueryProductsDto) {
    const { page, limit, search, categoryId, brandId } = query;
    const where: Prisma.ProductWhereInput = {
      isActive: true,
      isOnlineVisible: true,
    };

    if (categoryId) where.categoryId = categoryId;
    if (brandId) where.brandId = brandId;
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [products, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          category: { select: { id: true, name: true, slug: true } },
          brand: { select: { id: true, name: true, slug: true, logoUrl: true } },
          variants: {
            include: {
              inventories: {
                where: {
                  branch: { isActive: true, isOnlineFulfillment: true },
                },
                select: { stockQty: true, reservedQty: true },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.product.count({ where }),
    ]);

    const data = products.map((product) => ({
      ...product,
      variants: product.variants.map(({ inventories, ...variant }) => ({
        ...variant,
        onlineAvailableStock: inventories.reduce(
          (sum, inv) => sum + Math.max(0, inv.stockQty - inv.reservedQty),
          0,
        ),
      })),
    }));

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
