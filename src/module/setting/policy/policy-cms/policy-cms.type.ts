import type { PolicySlug } from './policy-cms.slots';
export { PolicySlug } from './policy-cms.slots';

export interface PolicyContent {
    slug: PolicySlug;
    title: string;
    description: string;
}
