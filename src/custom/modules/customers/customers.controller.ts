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
} from '@nestjs/common';
import {
  RequirePermissions,
  ResponseMessage,
} from '../../../core/common/decorators/index.js';
import { CustomersService } from './customers.service.js';
import {
  CreateCustomerDto,
  PayCustomerDueDto,
  QueryCustomersDto,
  UpdateCustomerDto,
} from './dto/customers.dto.js';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Post()
  @RequirePermissions('customers.manage')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Customer created successfully')
  create(@Body() dto: CreateCustomerDto) {
    return this.customersService.create(dto);
  }

  @Get()
  @RequirePermissions('customers.view')
  @ResponseMessage('Customers fetched successfully')
  findAll(@Query() query: QueryCustomersDto) {
    return this.customersService.findAll(query);
  }

  @Get('phone/:phone')
  @RequirePermissions('customers.view')
  @ResponseMessage('Customer fetched successfully')
  findByPhone(@Param('phone') phone: string) {
    return this.customersService.findByPhone(phone);
  }

  @Get(':id')
  @RequirePermissions('customers.view')
  @ResponseMessage('Customer fetched successfully')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.customersService.findOne(id);
  }

  @Patch(':id')
  @RequirePermissions('customers.manage')
  @ResponseMessage('Customer updated successfully')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerDto,
  ) {
    return this.customersService.update(id, dto);
  }

  @Post(':id/pay-due')
  @RequirePermissions('customers.manage')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Customer due payment recorded successfully')
  payDue(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PayCustomerDueDto,
  ) {
    return this.customersService.payDue(id, dto);
  }
}
