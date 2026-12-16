import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { Public } from '../../common/decorators/index.js';
import {
  StorefrontCheckoutDto,
  StorefrontHomeQueryDto,
  StorefrontProductsQueryDto,
  StorefrontTrackOrderQueryDto,
} from './dto/storefront.dto.js';
import { StorefrontService } from './storefront.service.js';

@Public()
@Controller('storefront')
export class StorefrontController {
  constructor(private readonly storefrontService: StorefrontService) {}

  @Get('home')
  @Header('Cache-Control', 'public, max-age=30')
  getHome(@Query() query?: StorefrontHomeQueryDto) {
    return this.storefrontService.getHome(Boolean(query?.includeOutOfStock));
  }

  @Get('banner')
  @Header('Cache-Control', 'public, max-age=30')
  getBanner() {
    return this.storefrontService.getBanner();
  }

  @Get('products')
  @Header('Cache-Control', 'public, max-age=30')
  getProducts(@Query() query: StorefrontProductsQueryDto) {
    return this.storefrontService.getProducts(query);
  }

  @Get('products/:slugOrId')
  @Header('Cache-Control', 'public, max-age=30')
  getProductBySlugOrId(@Param('slugOrId') slugOrId: string) {
    return this.storefrontService.getProductBySlugOrId(slugOrId);
  }

  @Post('checkout')
  @HttpCode(HttpStatus.CREATED)
  checkout(@Body() dto: StorefrontCheckoutDto) {
    return this.storefrontService.checkout(dto);
  }

  @Get('orders/track')
  trackOrder(@Query() query: StorefrontTrackOrderQueryDto) {
    return this.storefrontService.trackOrder(query);
  }
}
