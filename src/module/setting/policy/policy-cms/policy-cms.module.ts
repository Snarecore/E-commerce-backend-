import { Module, Provider } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { createPolicyCmsController } from './policy-cms.controller';
import { PolicyCmsRepository } from './policy-cms.repository';
import { PolicyCmsService } from './policy-cms.service';
import { POLICY_CMS_SLOTS, policyCmsServiceToken } from './policy-cms.slots';

const serviceProviders: Provider[] = POLICY_CMS_SLOTS.map((slot) => ({
	provide: policyCmsServiceToken(slot.path),
	useFactory: (dataSource: DataSource) => new PolicyCmsService(new PolicyCmsRepository(dataSource, slot.entity)),
	inject: [DataSource]
}));

/** All numbered policy pages (`/policy-one-cms` … `/policy-twelve-cms`), one table each. */
@Module({
	imports: [TypeOrmModule.forFeature(POLICY_CMS_SLOTS.map((slot) => slot.entity))],
	controllers: POLICY_CMS_SLOTS.map(createPolicyCmsController),
	providers: serviceProviders,
	exports: serviceProviders.map((provider) => (provider as { provide: string }).provide)
})
export class PolicyCmsModule {}
