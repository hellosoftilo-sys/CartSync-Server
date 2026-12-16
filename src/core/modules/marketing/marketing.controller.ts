import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import {
  Public,
  ResponseMessage,
  Roles,
} from '../../common/decorators/index.js';
import {
  CreatePromoCouponDto,
  SendCampaignDto,
  UpsertStoreBannerDto,
  ValidateCouponDto,
} from './dto/marketing.dto.js';
import { MarketingService } from './marketing.service.js';

@Controller('marketing')
export class MarketingController {
  constructor(private readonly marketingService: MarketingService) {}

  @Put('banner')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ResponseMessage('Storefront banner updated successfully')
  upsertBanner(@Body() dto: UpsertStoreBannerDto) {
    return this.marketingService.upsertBanner(dto);
  }

  @Get('coupons')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ResponseMessage('Promo coupons fetched successfully')
  listCoupons() {
    return this.marketingService.listCoupons();
  }

  @Post('coupons')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Promo coupon created successfully')
  createCoupon(@Body() dto: CreatePromoCouponDto) {
    return this.marketingService.createCoupon(dto);
  }

  @Public()
  @Post('coupons/validate')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Promo coupon validated successfully')
  validateCoupon(@Body() dto: ValidateCouponDto) {
    return this.marketingService.validateCoupon(dto);
  }

  @Get('audiences')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ResponseMessage('Audience segments computed successfully')
  getAudiences() {
    return this.marketingService.getAudiences();
  }

  @Post('campaigns/send')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Marketing campaign sent successfully')
  sendCampaign(@Body() dto: SendCampaignDto) {
    return this.marketingService.sendCampaign(dto);
  }

  @Get('campaigns')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ResponseMessage('Marketing campaigns fetched successfully')
  listCampaigns() {
    return this.marketingService.listCampaigns();
  }
}
