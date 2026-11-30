import { Global, Module } from '@nestjs/common';
import { AdminPermissionController } from './admin-permission.controller';
import { AdminPermissionService } from './admin-permission.service';

/** Global so PermissionsGuard and any controller can resolve AdminPermissionService. */
@Global()
@Module({
    controllers: [AdminPermissionController],
    providers: [AdminPermissionService],
    exports: [AdminPermissionService],
})
export class AdminPermissionModule {}
