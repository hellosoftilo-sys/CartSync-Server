import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  type AuthenticatedUser,
  CurrentUser,
  RequirePermissions,
  ResponseMessage,
} from '../../../core/common/decorators/index.js';
import { CashShiftsService } from './cash-shifts.service.js';
import {
  ActiveShiftQueryDto,
  CloseCashShiftDto,
  OpenCashShiftDto,
  QueryCashShiftsDto,
  RecordPettyCashExpenseDto,
} from './dto/cash-shifts.dto.js';

@Controller('cash-shifts')
export class CashShiftsController {
  constructor(private readonly cashShiftsService: CashShiftsService) {}

  @Get('active')
  @RequirePermissions('pos.checkout')
  @ResponseMessage('Active cash shift fetched successfully')
  getActiveShift(@Query() query: ActiveShiftQueryDto) {
    return this.cashShiftsService.getActiveShift(query.branchId);
  }

  @Post('open')
  @RequirePermissions('pos.checkout')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Cash shift opened successfully')
  openShift(
    @Body() dto: OpenCashShiftDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.cashShiftsService.openShift(dto, actor.id);
  }

  @Post(':id/expenses')
  @RequirePermissions('pos.checkout')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Petty cash expense recorded successfully')
  recordExpense(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecordPettyCashExpenseDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.cashShiftsService.recordExpense(id, dto, actor.id);
  }

  @Post(':id/close')
  @RequirePermissions('pos.checkout')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Cash shift closed successfully')
  closeShift(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseCashShiftDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.cashShiftsService.closeShift(id, dto, actor.id);
  }

  @Get()
  @RequirePermissions('orders.view')
  @ResponseMessage('Cash shifts fetched successfully')
  findAll(@Query() query: QueryCashShiftsDto) {
    return this.cashShiftsService.findAll(query);
  }
}
