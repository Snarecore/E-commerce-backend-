import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { Request } from 'express';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { RolesService } from './roles.service';
import { Roles as RequireRoles } from '../../decorators/role.decorator';
import { Role } from '../../enums/role.enum';
import { PermissionModule } from '../../decorators/permission.decorator';

/** Admin roles (named permission sets). Reading needs role_management:read, changes need :update. */
@RequireRoles(Role.ADMIN)
@PermissionModule('role_management', { POST: 'update', PATCH: 'update', DELETE: 'update' })
@Controller('roles')
export class RolesController {
	constructor(private readonly rolesService: RolesService) {}

	@Get()
	findAll() {
		return this.rolesService.findAll();
	}

	@Get(':id')
	findOne(@Param('id', new ParseUUIDPipe()) id: string) {
		return this.rolesService.findOne(id);
	}

	@Post()
	create(@Req() req: Request, @Body() dto: CreateRoleDto) {
		return this.rolesService.create((req.user as { id: string }).id, dto);
	}

	@Patch(':id')
	update(@Req() req: Request, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateRoleDto) {
		return this.rolesService.update((req.user as { id: string }).id, id, dto);
	}

	@Delete(':id')
	remove(@Req() req: Request, @Param('id', new ParseUUIDPipe()) id: string) {
		return this.rolesService.remove((req.user as { id: string }).id, id);
	}
}
