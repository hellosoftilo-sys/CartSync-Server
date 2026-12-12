import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Role } from '../../../generated/prisma/client.js';
import {
  RequirePermissions,
  ResponseMessage,
  Roles,
} from '../../../core/common/decorators/index.js';
import { BranchesService } from './branches.service.js';
import {
  CreateBranchDto,
  QueryBranchesDto,
  UpdateBranchDto,
} from './dto/branches.dto.js';

@Controller('branches')
export class BranchesController {
  constructor(private readonly branchesService: BranchesService) {}

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('branches.create')
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage('Branch created successfully')
  create(@Body() dto: CreateBranchDto) {
    return this.branchesService.create(dto);
  }

  @Get()
  @RequirePermissions('branches.view')
  @ResponseMessage('Branches fetched successfully')
  findAll(@Query() query: QueryBranchesDto) {
    return this.branchesService.findAll(query);
  }

  @Get(':id')
  @RequirePermissions('branches.view')
  @ResponseMessage('Branch fetched successfully')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.branchesService.findOne(id);
  }

  @Patch(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('branches.update')
  @ResponseMessage('Branch updated successfully')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBranchDto,
  ) {
    return this.branchesService.update(id, dto);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @RequirePermissions('branches.delete')
  @ResponseMessage('Branch deactivated successfully')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.branchesService.remove(id);
  }
}
