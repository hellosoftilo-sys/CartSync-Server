import { Body, Controller, Get, Patch, Put } from '@nestjs/common';
import {
  RequirePermissions,
  ResponseMessage,
} from '../../../core/common/decorators/index.js';
import { UpdateAiSettingsDto } from './dto/ai-settings.dto.js';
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
}
