import { BadRequestException, Injectable } from '@nestjs/common';
import { PolicyCmsRepository } from './policy-cms.repository';
import { ResponseUtils } from '../../../../utils/response.utils';
import { sanitizeRichText, toPlainText } from '../../../../utils/html-sanitizer.util';
import { UpdatePolicyCmsDto } from './dto/update-policy-cms.dto';
import { PolicySlug } from './policy-cms.type';

@Injectable()
export class PolicyCmsService {
    constructor(private readonly pages: PolicyCmsRepository) {}

    async read(slug: PolicySlug) {
        const page = await this.pages.read(slug);
        // null means the editor can create this page. A failed query must propagate.
        const data = page ? {
            slug,
            title: toPlainText(page.title),
            description: sanitizeRichText(page.description),
        } : null;
        return ResponseUtils.successResponseHandler(200, 'Policy retrieved.', 'data', data);
    }

    async save(slug: PolicySlug, dto: UpdatePolicyCmsDto) {
        const title = toPlainText(dto.title);
        const description = sanitizeRichText(dto.description);
        if (!title || !description || !toPlainText(description.replace(/&nbsp;|&#160;/gi, ' '))) {
            throw new BadRequestException('A title and policy text are required.');
        }
        const data = { slug, title, description };
        await this.pages.save(data);
        return ResponseUtils.successResponseHandler(200, 'Policy saved.', 'data', data);
    }
}
