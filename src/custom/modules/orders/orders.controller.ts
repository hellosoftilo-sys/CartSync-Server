import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  type AuthenticatedUser,
  CurrentUser,
  Public,
  RequirePermissions,
  ResponseMessage,
} from '../../../core/common/decorators/index.js';
import {
  CreateOnlineOrderDto,
  PosCheckoutDto,
  QueryOrdersDto,
  UpdateOrderStatusDto,
} from './dto/orders.dto.js';
import { CreateOrderExchangeDto } from './dto/create-order-exchange.dto.js';
import { OrdersService } from './orders.service.js';

@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post('pos/checkout')
  @RequirePermissions('pos.checkout')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('POS checkout completed successfully')
  posCheckout(
    @Body() dto: PosCheckoutDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.ordersService.posCheckout(dto, actor, () => {
      res.status(HttpStatus.OK);
    });
  }

  @Public()
  @Post('online')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Online order placed successfully')
  createOnlineOrder(@Body() dto: CreateOnlineOrderDto) {
    return this.ordersService.createOnlineOrder(dto);
  }

  @Get()
  @RequirePermissions('orders.view')
  @ResponseMessage('Orders fetched successfully')
  findAll(@Query() query: QueryOrdersDto) {
    return this.ordersService.findAll(query);
  }

  @Get('invoice/:invoiceNo')
  @RequirePermissions('orders.view')
  @ResponseMessage('Order fetched successfully')
  findByInvoiceNo(@Param('invoiceNo') invoiceNo: string) {
    return this.ordersService.findByInvoiceNo(invoiceNo);
  }

  @Get(':id')
  @RequirePermissions('orders.view')
  @ResponseMessage('Order fetched successfully')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.ordersService.findOne(id);
  }

  @Patch(':id/status')
  @RequirePermissions('orders.manage')
  @ResponseMessage('Order status updated successfully')
  updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrderStatusDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.ordersService.updateStatus(id, dto, actor.id);
  }

  @Post(':id/exchange')
  @RequirePermissions('orders.manage')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Order exchange/return processed successfully')
  processExchangeOrReturn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateOrderExchangeDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.ordersService.processExchangeOrReturn(id, dto, actor.id);
  }
}
