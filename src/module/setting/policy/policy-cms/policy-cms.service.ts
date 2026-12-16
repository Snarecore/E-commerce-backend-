import { HttpException, HttpStatus } from '@nestjs/common';
import { ResponseUtils, ApiResponse } from '../../../../utils/response.utils';
import { omit } from '../../../../utils/helper.utils';
import { PolicyCmsRepository } from './policy-cms.repository';
import { UpdatePolicyCmsDto } from './dto/update-policy-cms.dto';
import { PolicyCmsInterface } from './policy-cms.type';

/** Single-row CMS content for one policy page. One instance per page; see PolicyCmsModule. */
export class PolicyCmsService {
	constructor(private readonly repository: PolicyCmsRepository) {}

	async updateOrCreateData(dto: UpdatePolicyCmsDto): Promise<ApiResponse<PolicyCmsInterface>> {
		const existing = await this.repository.findOneByQuery();
		if (!existing) {
			const created = await this.repository.create(dto);
			if (!created) {
				throw new HttpException('Something went wrong! Please try again.', HttpStatus.INTERNAL_SERVER_ERROR);
			}
			return ResponseUtils.successResponseHandler(201, 'Data created successfully.', 'data', created);
		}

		const updated = await this.repository.update(existing.id, dto);
		if (!updated) {
			throw new HttpException('Something went wrong! Please try again.', HttpStatus.INTERNAL_SERVER_ERROR);
		}
		return ResponseUtils.successResponseHandler(200, 'Data updated successfully.', 'data', updated);
	}

	async findAll() {
		const data = await this.repository.findAll({});
		const metaKeys = ['createdAt', 'updatedAt', 'isDeleted'] as const;
		const payload = data[0] ? omit(data[0], [...metaKeys]) : null;
		return ResponseUtils.successResponseHandler(200, 'Data retrieved successfully.', 'data', payload);
	}
}
