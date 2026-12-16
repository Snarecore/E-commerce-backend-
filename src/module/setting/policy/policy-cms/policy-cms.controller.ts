import { Body, Controller, Get, Inject, Post, Type, UseGuards } from '@nestjs/common';
import { CONFIG } from '../../../../utils/config';
import { ApiResponse } from '../../../../utils/response.utils';
import { JwtAuthGuard } from '../../../../guards/jwt-auth.guard';
import { RolesGuard } from '../../../../guards/role.guard';
import { Roles } from '../../../../decorators/role.decorator';
import { Role } from '../../../../enums/role.enum';
import { Public } from '../../../../decorators/public.decorator';
import { PermissionModule } from '../../../../decorators/permission.decorator';
import { PolicyCmsService } from './policy-cms.service';
import { UpdatePolicyCmsDto } from './dto/update-policy-cms.dto';
import { PolicyCmsInterface } from './policy-cms.type';
import { PolicyCmsSlot, policyCmsServiceToken } from './policy-cms.slots';

/**
 * Builds the controller for one policy page. Route decorators need a literal path,
 * so each page gets its own class; the body is shared.
 */
export function createPolicyCmsController(slot: PolicyCmsSlot): Type<unknown> {
	@PermissionModule('policy', { POST: 'update' })
	@Controller({ path: slot.path, version: CONFIG.API_VERSION })
	class PolicyCmsController {
		constructor(@Inject(policyCmsServiceToken(slot.path)) private readonly service: PolicyCmsService) {}

		@UseGuards(JwtAuthGuard, RolesGuard)
		@Roles(Role.ADMIN)
		@Post()
		async updateOrCreateData(@Body() dto: UpdatePolicyCmsDto): Promise<ApiResponse<PolicyCmsInterface>> {
			return this.service.updateOrCreateData(dto);
		}

		@Public()
		@Get()
		async findAll() {
			return this.service.findAll();
		}
	}

	// Distinct class names keep Nest logs and Swagger operation ids readable (e.g. PolicyOneCmsController).
	Object.defineProperty(PolicyCmsController, 'name', { value: `${slot.entity.name}Controller` });
	return PolicyCmsController;
}
