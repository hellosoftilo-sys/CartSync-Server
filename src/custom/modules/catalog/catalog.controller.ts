import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Role } from '../../../generated/prisma/client.js';
import {
  type AuthenticatedUser,
  CurrentUser,
  Public,
  RequirePermissions,
  ResponseMessage,
  Roles,
} from '../../../core/common/decorators/index.js';
import { CatalogService } from './catalog.service.js';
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

@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  // =========================================================================
  // Storefront (Public)
  // =========================================================================

  @Public()
  @Get('storefront/products')
  @ResponseMessage('Storefront products fetched successfully')
  findStorefrontProducts(@Query() query: QueryProductsDto) {
    return this.catalogService.findStorefrontProducts(query);
  }

  @Public()
  @Get('storefront/categories')
  @ResponseMessage('Storefront categories fetched successfully')
  findStorefrontCategories() {
    return this.catalogService.findAllCategories(false);
  }

  @Public()
  @Get('storefront/brands')
  @ResponseMessage('Storefront brands fetched successfully')
  findStorefrontBrands() {
    return this.catalogService.findAllBrands();
  }

  // =========================================================================
  // Categories
  // =========================================================================

  @Post('categories')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Category created successfully')
  createCategory(@Body() dto: CreateCategoryDto) {
    return this.catalogService.createCategory(dto);
  }

  @Get('categories')
  @RequirePermissions('catalog.view')
  @ResponseMessage('Categories fetched successfully')
  findAllCategories(@Query('includeInactive') includeInactive?: string) {
    return this.catalogService.findAllCategories(includeInactive === 'true');
  }

  @Patch('categories/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @ResponseMessage('Category updated successfully')
  updateCategory(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCategoryDto,
  ) {
    return this.catalogService.updateCategory(id, dto);
  }

  // =========================================================================
  // Brands
  // =========================================================================

  @Post('brands')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Brand created successfully')
  createBrand(@Body() dto: CreateBrandDto) {
    return this.catalogService.createBrand(dto);
  }

  @Get('brands')
  @RequirePermissions('catalog.view')
  @ResponseMessage('Brands fetched successfully')
  findAllBrands() {
    return this.catalogService.findAllBrands();
  }

  @Patch('brands/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @ResponseMessage('Brand updated successfully')
  updateBrand(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBrandDto,
  ) {
    return this.catalogService.updateBrand(id, dto);
  }

  // =========================================================================
  // Products & Variants
  // =========================================================================

  @Post('products')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Product created successfully')
  createProduct(@Body() dto: CreateProductDto) {
    return this.catalogService.createProduct(dto);
  }

  @Get('products')
  @RequirePermissions('catalog.view')
  @ResponseMessage('Products fetched successfully')
  findAllProducts(
    @Query() query: QueryProductsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.catalogService.findAllProducts(query, user);
  }

  @Get('products/:id')
  @RequirePermissions('catalog.view')
  @ResponseMessage('Product fetched successfully')
  findOneProduct(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.catalogService.findOneProduct(id, user);
  }

  @Patch('products/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @ResponseMessage('Product updated successfully')
  updateProduct(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
  ) {
    return this.catalogService.updateProduct(id, dto);
  }

  @Delete('products/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @ResponseMessage('Product deactivated successfully')
  removeProduct(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalogService.removeProduct(id);
  }

  @Post('products/:id/variants')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Product variant created successfully')
  addVariant(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateProductVariantDto,
  ) {
    return this.catalogService.addVariant(id, dto);
  }

  @Patch('variants/:variantId')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @ResponseMessage('Product variant updated successfully')
  updateVariant(
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: UpdateProductVariantDto,
  ) {
    return this.catalogService.updateVariant(variantId, dto);
  }

  @Get('variants/lookup/:code')
  @RequirePermissions('catalog.view')
  @ResponseMessage('Variant fetched successfully')
  findVariantByCode(
    @Param('code') code: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.catalogService.findVariantByCode(code, user);
  }
}
