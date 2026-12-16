import { DataSource, EntityTarget } from 'typeorm';
import { AbstractRepository } from '../../../../database/abstract.repository';
import { PolicyCmsEntity } from './entities/policy-cms.entity';

/** One instance per policy table; created by PolicyCmsModule's factory providers. */
export class PolicyCmsRepository extends AbstractRepository<PolicyCmsEntity> {
	constructor(dataSource: DataSource, entity: EntityTarget<PolicyCmsEntity>) {
		super(dataSource, entity);
	}
}
