import { Body, Controller, Get, HttpCode, Param, ParseEnumPipe, Post, UseGuards } from '@nestjs/common';
import { CONFIG } from '../../../../utils/config';
import { JwtAuthGuard } from '../../../../guards/jwt-auth.guard';
import { RolesGuard } from '../../../../guards/role.guard';
import { Roles } from '../../../../decorators/role.decorator';
import { Role } from '../../../../enums/role.enum';
import { Public } from '../../../../decorators/public.decorator';
import { PermissionModule } from '../../../../decorators/permission.decorator';
import { PolicyCmsService } from './policy-cms.service';
import { UpdatePolicyCmsDto } from './dto/update-policy-cms.dto';
import { PolicySlug } from './policy-cms.type';

@PermissionModule('policy', { POST: 'update' })
@Controller({ path: 'policies', version: CONFIG.API_VERSION })
export class PolicyCmsController {
    constructor(private readonly service: PolicyCmsService) {}

    @Public()
    @Get(':slug')
    read(@Param('slug', new ParseEnumPipe(PolicySlug)) slug: PolicySlug) {
        return this.service.read(slug);
    }

    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    @Post(':slug')
    @HttpCode(200)
    save(@Param('slug', new ParseEnumPipe(PolicySlug)) slug: PolicySlug, @Body() dto: UpdatePolicyCmsDto) {
        return this.service.save(slug, dto);
    }
}
