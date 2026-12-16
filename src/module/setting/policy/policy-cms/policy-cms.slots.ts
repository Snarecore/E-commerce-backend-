import { Type } from '@nestjs/common';
import {
	PolicyCmsEntity,
	PolicyOneCms,
	PolicyTwoCms,
	PolicyThreeCms,
	PolicyFourCms,
	PolicyFiveCms,
	PolicySixCms,
	PolicySevenCms,
	PolicyEightCms,
	PolicyNineCms,
	PolicyTenCms,
	PolicyElevenCms,
	PolicyTwelveCms
} from './entities/policy-cms.entity';

export interface PolicyCmsSlot {
	/** Route path and table name, e.g. `policy-one-cms`. */
	path: string;
	entity: Type<PolicyCmsEntity>;
}

/** Every numbered policy page. Adding a page means adding an entity above and a line here. */
export const POLICY_CMS_SLOTS: readonly PolicyCmsSlot[] = [
	{ path: 'policy-one-cms', entity: PolicyOneCms },
	{ path: 'policy-two-cms', entity: PolicyTwoCms },
	{ path: 'policy-three-cms', entity: PolicyThreeCms },
	{ path: 'policy-four-cms', entity: PolicyFourCms },
	{ path: 'policy-five-cms', entity: PolicyFiveCms },
	{ path: 'policy-six-cms', entity: PolicySixCms },
	{ path: 'policy-seven-cms', entity: PolicySevenCms },
	{ path: 'policy-eight-cms', entity: PolicyEightCms },
	{ path: 'policy-nine-cms', entity: PolicyNineCms },
	{ path: 'policy-ten-cms', entity: PolicyTenCms },
	{ path: 'policy-eleven-cms', entity: PolicyElevenCms },
	{ path: 'policy-twelve-cms', entity: PolicyTwelveCms }
];

export const policyCmsServiceToken = (path: string): string => `PolicyCmsService:${path}`;
