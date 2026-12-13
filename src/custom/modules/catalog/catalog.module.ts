import { Module } from '@nestjs/common';
import { MediaModule } from '../../../core/modules/media/media.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { AiPhotoEnhancerService } from './ai-photo-enhancer.service.js';
import { CatalogController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';
import { ProductsController } from './products.controller.js';

@Module({
  imports: [MediaModule, SettingsModule],
  controllers: [CatalogController, ProductsController],
  providers: [CatalogService, AiPhotoEnhancerService],
  exports: [CatalogService, AiPhotoEnhancerService],
})
export class CatalogModule {}
