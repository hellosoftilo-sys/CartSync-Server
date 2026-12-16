import { Module } from '@nestjs/common';
import { StorefrontModule } from '../../../core/modules/storefront/storefront.module.js';
import { BranchesController } from './branches.controller.js';
import { BranchesService } from './branches.service.js';

@Module({
  imports: [StorefrontModule],
  controllers: [BranchesController],
  providers: [BranchesService],
  exports: [BranchesService],
})
export class BranchesModule {}
