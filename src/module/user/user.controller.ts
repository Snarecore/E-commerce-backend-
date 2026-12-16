import { UploadPolicy, uploadOptions } from '../../common/upload/upload.policy';
import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UploadedFiles, UseGuards, UseInterceptors, ParseUUIDPipe } from '@nestjs/common';
import { CONFIG } from '../../utils/config';
import { UserService } from './user.service';
import { ApiResponse } from '../../utils/response.utils';
import { UserInterface } from './type/user.type';
import { UserFilterDto } from './dto/user-filter.dto';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { RolesGuard } from '../../guards/role.guard';
import { Roles } from '../../decorators/role.decorator';
import { Role } from '../../enums/role.enum';
import { Request } from 'express';
import { UpdateUserProfileDto } from './dto/update-user-profile.dto';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { UploadMulterFile } from '../space-module/space-service';
import { UpdatePasswordDto } from './dto/update-password.dto';
import { AdminPermissionService } from '../admin-permission/admin-permission.service';
import { RequirePermission } from '../../decorators/permission.decorator';

@Controller({ path: 'user', version: CONFIG.API_VERSION })
export class UserController {
    constructor(
        private readonly userService: UserService,
        private readonly adminPermissionService: AdminPermissionService
    ) { }

    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.CUSTOMER)
    @Patch('/customer-profile')
    @UseInterceptors(FileFieldsInterceptor([
            { name: "profileImage", maxCount: 1 }
        ], uploadOptions(UploadPolicy.CUSTOMER_IMAGE)))
    async updateCustomerProfile(
        @Req() req: Request,
        @Body() dto: UpdateUserProfileDto,
        @UploadedFiles() files: {
            profileImage?: UploadMulterFile
        }
    ) {
        return await this.userService.updateCustomerProfile(req.user, dto, files);
    }

    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.CUSTOMER)
    @Patch('/customer-password')
    async updateCustomerPassword(
        @Req() req: Request,
        @Body() dto: UpdatePasswordDto
    ) {
        return await this.userService.updatePassword(req.user, dto);
    }

    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    @RequirePermission('users:read', 'admins:read')
    @Get()
    async findAll(@Req() req: Request, @Query() dto: UserFilterDto): Promise<ApiResponse<{ data: UserInterface[]; total: number; page: number; limit: number; pageCount: number; }>> {
        // Listing admins and listing customers are separate permissions; an unfiltered list needs both
        const actorId = (req.user as { id: string }).id;
        if (dto.role !== Role.CUSTOMER) await this.adminPermissionService.assertPermission(actorId, 'admins:read');
        if (dto.role !== Role.ADMIN) await this.adminPermissionService.assertPermission(actorId, 'users:read');
        return await this.userService.findAll(dto);
    }

    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.CUSTOMER)
    @Get('/customer')
    async findCustomerData(@Req() req: Request) {
        return await this.userService.findOneCustomer(req.user);
    }

    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    @RequirePermission('users:delete', 'admins:delete')
    @Delete(':id')
    async remove(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string): Promise<ApiResponse<boolean>> {
        // Removing an admin needs admins:delete, so users:delete cannot be used to remove admins
        await this.adminPermissionService.assertCanDeleteUser((req.user as { id: string }).id, id);
        return await this.userService.remove(id);
    }
}
