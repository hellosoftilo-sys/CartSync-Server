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
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { Role } from '@prisma/client';
import {
  type AuthenticatedUser,
  CurrentUser,
  RequirePermissions,
  ResponseMessage,
  Roles,
} from '../../../core/common/decorators/index.js';
import type { UploadedMediaFile } from '../../../core/modules/media/interfaces/storage-provider.interface.js';
import { AiPhotoEnhancerService } from './ai-photo-enhancer.service.js';
import { CatalogService } from './catalog.service.js';
import { AiEnhanceImageDto } from './dto/ai-enhance-image.dto.js';
import {
  CreateProductDto,
  CreateProductVariantDto,
  QueryProductsDto,
  UpdateProductDto,
} from './dto/catalog.dto.js';

@Controller('products')
export class ProductsController {
  constructor(
    private readonly catalogService: CatalogService,
    private readonly aiPhotoEnhancerService: AiPhotoEnhancerService,
  ) {}

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Product created successfully')
  create(@Body() dto: CreateProductDto) {
    return this.catalogService.createProduct(dto);
  }

  @Get()
  @RequirePermissions('catalog.view')
  @ResponseMessage('Products fetched successfully')
  findAll(
    @Query() query: QueryProductsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.catalogService.findAllProducts(query, user);
  }

  @Get('lookup/:code')
  @RequirePermissions('catalog.view')
  @ResponseMessage('Variant fetched successfully')
  findVariantByCode(
    @Param('code') code: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.catalogService.findVariantByCode(code, user);
  }

  @Get(':id')
  @RequirePermissions('catalog.view')
  @ResponseMessage('Product fetched successfully')
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.catalogService.findOneProduct(id, user);
  }

  @Patch(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @ResponseMessage('Product updated successfully')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
  ) {
    return this.catalogService.updateProduct(id, dto);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('catalog.manage')
  @ResponseMessage('Product deactivated successfully')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalogService.removeProduct(id);
  }

  @Post('ai-enhance-image')
  @RequirePermissions('catalog.manage')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  @ResponseMessage('Product image enhanced successfully')
  aiEnhanceImage(
    @UploadedFile() file: UploadedMediaFile | undefined,
    @Body() dto: AiEnhanceImageDto,
  ) {
    return this.aiPhotoEnhancerService.enhanceProductImage(file, dto);
  }

  @Post(':id/variants')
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
}
