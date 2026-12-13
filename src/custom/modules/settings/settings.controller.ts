import { Body, Controller, Get, Put } from '@nestjs/common';
import {
  RequirePermissions,
  ResponseMessage,
} from '../../../core/common/decorators/index.js';
import { UpdateAiSettingsDto } from './dto/ai-settings.dto.js';
import { SettingsService } from './settings.service.js';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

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
