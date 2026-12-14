import { Body, Controller, Get, Patch, Post, Put } from '@nestjs/common';
import { Role } from '@prisma/client';
import {
  RequirePermissions,
  ResponseMessage,
  Roles,
} from '../../../core/common/decorators/index.js';
import { UpdateAiSettingsDto } from './dto/ai-settings.dto.js';
import {
  TestStorageSettingsDto,
  UpdateStorageSettingsDto,
} from './dto/storage-settings.dto.js';
import { UpdateStoreSettingsDto } from './dto/store-settings.dto.js';
import { SettingsService } from './settings.service.js';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  @RequirePermissions('settings.manage')
  @ResponseMessage('Store settings fetched successfully')
  getStoreSettings() {
    return this.settingsService.getStoreSettings();
  }

  @Patch()
  @RequirePermissions('settings.manage')
  @ResponseMessage('Store settings updated successfully')
  updateStoreSettings(@Body() dto: UpdateStoreSettingsDto) {
    return this.settingsService.updateStoreSettings(dto);
  }

  @Get('ai')
  @RequirePermissions('settings.manage')
  @ResponseMessage('AI settings fetched successfully')
  getAiSettings() {
    return this.settingsService.getAiSettings();
  }

  @Put('ai')
  @RequirePermissions('settings.manage')
  @ResponseMessage('AI settings updated successfully')
  updateAiSettings(@Body() dto: UpdateAiSettingsDto) {
    return this.settingsService.updateAiSettings(dto);
  }

  @Get('storage')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('settings.manage')
  @ResponseMessage('Storage settings fetched successfully')
  getStorageSettings() {
    return this.settingsService.getStorageSettings();
  }

  @Patch('storage')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('settings.manage')
  @ResponseMessage('Storage settings updated successfully')
  updateStorageSettings(@Body() dto: UpdateStorageSettingsDto) {
    return this.settingsService.updateStorageSettings(dto);
  }

  @Post('storage/test')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('settings.manage')
  @ResponseMessage('Storage connection test succeeded')
  testStorageConnection(@Body() dto: TestStorageSettingsDto) {
    return this.settingsService.testStorageConnection(dto);
  }
}
