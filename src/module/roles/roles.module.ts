import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Roles } from './entities/role.entity';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';

// AdminPermissionService comes from the global AdminPermissionModule.
@Module({
	imports: [TypeOrmModule.forFeature([Roles])],
	controllers: [RolesController],
	providers: [RolesService],
	exports: [RolesService]
})
export class RolesModule {}
