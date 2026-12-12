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
import { Role } from '../../../generated/prisma/client.js';
import {
  type AuthenticatedUser,
  CurrentUser,
  RequirePermissions,
  ResponseMessage,
  Roles,
} from '../../../core/common/decorators/index.js';
import {
  CreateStockTransferDto,
  QueryStockTransfersDto,
} from './dto/stock-transfers.dto.js';
import { StockTransfersService } from './stock-transfers.service.js';

@Controller('stock-transfers')
export class StockTransfersController {
  constructor(private readonly stockTransfersService: StockTransfersService) {}

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('transfers.create')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Stock transfer created successfully')
  create(
    @Body() dto: CreateStockTransferDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.stockTransfersService.create(dto, actor.id);
  }

  @Get()
  @RequirePermissions('transfers.view')
  @ResponseMessage('Stock transfers fetched successfully')
  findAll(@Query() query: QueryStockTransfersDto) {
    return this.stockTransfersService.findAll(query);
  }

  @Get(':id')
  @RequirePermissions('transfers.view')
  @ResponseMessage('Stock transfer fetched successfully')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.stockTransfersService.findOne(id);
  }

  @Post(':id/dispatch')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('transfers.manage')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Stock transfer dispatched successfully')
  dispatch(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.stockTransfersService.dispatch(id, actor.id);
  }

  @Post(':id/receive')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('transfers.manage')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Stock transfer received successfully')
  receive(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.stockTransfersService.receive(id, actor.id);
  }

  @Post(':id/cancel')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('transfers.manage')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Stock transfer cancelled successfully')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.stockTransfersService.cancel(id, actor.id);
  }
}
