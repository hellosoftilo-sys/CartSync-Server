import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { Role } from '@prisma/client';
import { ResponseMessage, Roles } from '../../common/decorators/index.js';
import { UpdateLoyaltySettingDto } from './dto/loyalty.dto.js';
import { LoyaltyService } from './loyalty.service.js';

@Controller('loyalty')
export class LoyaltyController {
  constructor(private readonly loyaltyService: LoyaltyService) {}

  @Get('settings')
  @ResponseMessage('Loyalty settings fetched successfully')
  getSettings() {
    return this.loyaltyService.getSettings();
  }

  @Put('settings')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ResponseMessage('Loyalty settings updated successfully')
  updateSettings(@Body() dto: UpdateLoyaltySettingDto) {
    return this.loyaltyService.updateSettings(dto);
  }

  @Get('customer/:phone')
  @ResponseMessage('Customer loyalty profile fetched successfully')
  getCustomerLoyalty(@Param('phone') phone: string) {
    return this.loyaltyService.getCustomerLoyaltyByPhone(phone);
  }
}
