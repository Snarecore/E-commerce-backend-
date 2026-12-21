import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PolicyPage } from './entities/policy-cms.entity';
import { PolicyContent, PolicySlug } from './policy-cms.type';

@Injectable()
export class PolicyCmsRepository {
    constructor(@InjectRepository(PolicyPage) private readonly pages: Repository<PolicyPage>) {}

    read(slug: PolicySlug) {
        return this.pages.findOneBy({ slug });
    }

    save(data: PolicyContent) {
        return this.pages.upsert(data, ['slug']);
    }
}
