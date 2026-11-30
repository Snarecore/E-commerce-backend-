import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Req } from '@nestjs/common';
import { Request } from 'express';
import { AdminPermissionService } from './admin-permission.service';
import { UpdateAdminAccessDto } from './dto/update-admin-access.dto';
import { PermissionModule, SkipPermission } from '../../decorators/permission.decorator';
import { Roles } from '../../decorators/role.decorator';
import { Role } from '../../enums/role.enum';
import { CONFIG } from '../../utils/config';

@Controller({ path: 'admin-permissions', version: CONFIG.API_VERSION })
@Roles(Role.ADMIN)
@PermissionModule('role_management', { PUT: 'update' })
export class AdminPermissionController {
    constructor(private readonly service: AdminPermissionService) {}

    /** The module/action matrix the admin panel renders. */
    @SkipPermission()
    @Get('catalog')
    getCatalog() {
        return this.service.getCatalog();
    }

    /** The signed-in admin's own access, used to hide menus and buttons in the panel. */
    @SkipPermission()
    @Get('me')
    getMyAccess(@Req() req: Request) {
        return this.service.getMyAccess((req.user as { id: string }).id);
    }

    @Get()
    listAdmins() {
        return this.service.listAdmins();
    }

    /** Assigns a role, super admin access, or no access to an admin. */
    @Put(':userId')
    updateAdminAccess(
        @Req() req: Request,
        @Param('userId', new ParseUUIDPipe()) userId: string,
        @Body() dto: UpdateAdminAccessDto
    ) {
        return this.service.updateAdminAccess(
            (req.user as { id: string }).id,
            userId,
            dto.superAdmin === true ? { superAdmin: true } : { roleId: dto.roleId ?? null }
        );
    }
}
