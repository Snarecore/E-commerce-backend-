import { Module, Global } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog } from './entities/audit-log.entity';
import { AuditLogService } from './audit-log.service';
import { AuditLogRetentionService } from './audit-log-retention.service';
import { AuditLogController } from './audit-log.controller';
import { AuditLogInterceptor } from './interceptors/audit-log.interceptor';

@Global()
@Module({
    imports: [TypeOrmModule.forFeature([AuditLog])],
    controllers: [AuditLogController],
    providers: [
        AuditLogService,
        AuditLogRetentionService,
        {
            provide: APP_INTERCEPTOR,
            useClass: AuditLogInterceptor
        }
    ],
    exports: [AuditLogService]
})
export class AuditLogModule {}
