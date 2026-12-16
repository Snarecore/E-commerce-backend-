import { Column, Entity } from 'typeorm';
import { AbstractEntity } from '../../../../../database/abstract.entity';

/**
 * Shared columns for the numbered storefront policy pages.
 * Each page keeps its own table, so the schema is unchanged; only the code is shared.
 */
export abstract class PolicyCmsEntity extends AbstractEntity {
	@Column({ type: 'varchar' })
	title: string;

	@Column({ type: 'text' })
	description: string;
}

@Entity('policy-one-cms')
export class PolicyOneCms extends PolicyCmsEntity {}

@Entity('policy-two-cms')
export class PolicyTwoCms extends PolicyCmsEntity {}

@Entity('policy-three-cms')
export class PolicyThreeCms extends PolicyCmsEntity {}

@Entity('policy-four-cms')
export class PolicyFourCms extends PolicyCmsEntity {}

@Entity('policy-five-cms')
export class PolicyFiveCms extends PolicyCmsEntity {}

@Entity('policy-six-cms')
export class PolicySixCms extends PolicyCmsEntity {}

@Entity('policy-seven-cms')
export class PolicySevenCms extends PolicyCmsEntity {}

@Entity('policy-eight-cms')
export class PolicyEightCms extends PolicyCmsEntity {}

@Entity('policy-nine-cms')
export class PolicyNineCms extends PolicyCmsEntity {}

@Entity('policy-ten-cms')
export class PolicyTenCms extends PolicyCmsEntity {}

@Entity('policy-eleven-cms')
export class PolicyElevenCms extends PolicyCmsEntity {}

@Entity('policy-twelve-cms')
export class PolicyTwelveCms extends PolicyCmsEntity {}
