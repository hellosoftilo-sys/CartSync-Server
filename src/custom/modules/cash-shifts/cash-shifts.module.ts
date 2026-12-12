import { Module } from '@nestjs/common';
import { CashShiftsController } from './cash-shifts.controller.js';
import { CashShiftsService } from './cash-shifts.service.js';

@Module({
  controllers: [CashShiftsController],
  providers: [CashShiftsService],
  exports: [CashShiftsService],
})
export class CashShiftsModule {}
