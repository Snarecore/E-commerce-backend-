import { Controller, Get, Post, Body, UseGuards } from '@nestjs/common';
import { CONFIG } from '../../../../utils/config';
import { ApiResponse } from '../../../../utils/response.utils';
import { JwtAuthGuard } from '../../../../guards/jwt-auth.guard';
import { RolesGuard } from '../../../../guards/role.guard';
import { Roles } from '../../../../decorators/role.decorator';
import { Role } from '../../../../enums/role.enum';
import { Public } from '../../../../decorators/public.decorator';
import { PolicyThreeCmsService } from './policy-three-cms.service';
import { UpdatePolicyThreeCmsDto } from './dto/update-policy-three-cms.dto';
import { PolicyThreeCmsInterface } from './type/policy-three-cms.type';
import { PolicyThreeCms } from './entities/policy-three-cms.entity';
import { PermissionModule } from '../../../../decorators/permission.decorator';

@PermissionModule('policy', { POST: 'update' })
@Controller({ path: "policy-three-cms", version: CONFIG.API_VERSION })
export class PolicyThreeCmsController {
	constructor(private readonly service: PolicyThreeCmsService) { }

	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.ADMIN)
	@Post()
	async updateOrCreateData(
		@Body() dto: UpdatePolicyThreeCmsDto
	): Promise<ApiResponse<PolicyThreeCmsInterface>> {
		return await this.service.updateOrCreateData(dto);
	}

	@Public()
	@Get()
	async findAll() {
		return await this.service.findAll();
	}
}
