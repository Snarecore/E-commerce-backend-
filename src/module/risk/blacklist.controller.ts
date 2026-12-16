import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CONFIG } from '../../utils/config';
import { BlacklistService } from './services/blacklist.service';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { RolesGuard } from '../../guards/role.guard';
import { Roles } from '../../decorators/role.decorator';
import { Role } from '../../enums/role.enum';
import { BlacklistSubjectTypeEnum } from './entity/blacklist.entity';
import { BlacklistListQueryDto, CreateBlacklistDto, EvaluateRiskQueryDto, RevokeBlacklistDto } from './dto/blacklist.dto';
import { ResponseUtils } from '../../utils/response.utils';

import { PhoneHashService } from './services/phone-hash.service';
import { PermissionModule, RequirePermission } from '../../decorators/permission.decorator';

@PermissionModule('blacklist')
@Controller({
  path: 'site/blacklist',
  version: CONFIG.API_VERSION,
})
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
export class BlacklistController {
  constructor(
    private readonly blacklistService: BlacklistService,
    private readonly phoneHashService: PhoneHashService,
  ) {}

  @RequirePermission('blacklist:read', 'orders:read')
  @Get('evaluate')
  async evaluateCustomerRisk(
    @Query() query: EvaluateRiskQueryDto,
  ) {
    const data = await this.blacklistService.evaluateRiskForCustomer({
      phone: query.phone,
      email: query.email,
      ipAddress: query.ip,
    });
    return ResponseUtils.successResponseHandler(200, 'Risk evaluated successfully', 'data', data);
  }

  @Get()
  async getBlacklist(@Query() query: BlacklistListQueryDto) {
    const data = await this.blacklistService.listBlacklists(query);
    return ResponseUtils.successResponseHandler(200, 'Blacklist retrieved successfully', 'data', data);
  }

  @Post()
  async createBlacklist(
    @Body() dto: CreateBlacklistDto,
    @Req() req: any,
  ) {
    const adminId = req.user?.id || req.user?.userId || 'admin';
    let valueHash = dto.valueHash;

    if (dto.subjectType === BlacklistSubjectTypeEnum.PHONE && (!valueHash || valueHash.length < 32)) {
      const phoneToHash = dto.displayValue || dto.valueHash || '';
      if (phoneToHash) {
        const { hash } = this.phoneHashService.normalizeAndHash(phoneToHash);
        valueHash = hash;
      }
    }

    const result = await this.blacklistService.createBlacklistWithAudit({
      ...dto,
      valueHash,
      adminId,
    });
    return ResponseUtils.successResponseHandler(201, 'Blacklist entry created successfully', 'data', result);
  }

  @Patch(':id')
  async revokeBlacklist(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RevokeBlacklistDto,
    @Req() req: any,
  ) {
    const adminId = req.user?.id || req.user?.userId || 'admin';
    const result = await this.blacklistService.revokeBlacklistWithAudit(
      id,
      adminId,
      body?.reason,
    );
    return ResponseUtils.successResponseHandler(200, 'Blacklist entry revoked successfully', 'data', result);
  }
}
