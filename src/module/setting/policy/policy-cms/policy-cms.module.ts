import { PolicyCmsRepository } from './policy-cms.repository';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PolicyPage } from './entities/policy-cms.entity';
import { PolicyCmsController } from './policy-cms.controller';
import { PolicyCmsService } from './policy-cms.service';

@Module({
    imports: [TypeOrmModule.forFeature([PolicyPage])],
    controllers: [PolicyCmsController],
    providers: [PolicyCmsService, PolicyCmsRepository],
})
export class PolicyCmsModule {}
