import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { IS_PUBLIC_KEY } from '../../../../decorators/public.decorator';
import { ROLES_KEY } from '../../../../decorators/role.decorator';
import { PERMISSION_MODULE_KEY } from '../../../../decorators/permission.decorator';
import { JwtAuthGuard } from '../../../../guards/jwt-auth.guard';
import { RolesGuard } from '../../../../guards/role.guard';
import { Role } from '../../../../enums/role.enum';
import { PolicyCmsController } from './policy-cms.controller';
import { PolicyCmsService } from './policy-cms.service';
import { PolicyCmsRepository } from './policy-cms.repository';
import { PolicySlug } from './policy-cms.type';

describe('Named policy pages', () => {
    const pages = { read: jest.fn(), save: jest.fn() };
    const controller = new PolicyCmsController(new PolicyCmsService(pages as unknown as PolicyCmsRepository));
    beforeEach(() => jest.resetAllMocks());

    it('exposes public reads and restricts updates to authorized administrators', () => {
        expect(Reflect.getMetadata(PATH_METADATA, PolicyCmsController)).toBe('policies');
        expect(Reflect.getMetadata(PATH_METADATA, controller.read)).toBe(':slug');
        expect(Reflect.getMetadata(IS_PUBLIC_KEY, controller.read)).toBe(true);
        expect(Reflect.getMetadata(IS_PUBLIC_KEY, controller.save)).toBeFalsy();
        expect(Reflect.getMetadata(ROLES_KEY, controller.save)).toEqual([Role.ADMIN]);
        expect(Reflect.getMetadata(GUARDS_METADATA, controller.save)).toEqual([JwtAuthGuard, RolesGuard]);
        expect(Reflect.getMetadata(PERMISSION_MODULE_KEY, PolicyCmsController)).toEqual({ module: 'policy', methodMap: { POST: 'update' } });
    });

    it.each(Object.values(PolicySlug))('isolates %s and sanitizes both old and new content', async slug => {
        const input = { title: '<b>Title</b>', description: '<p>Body</p><script>bad()</script>' };
        const expected = { slug, title: 'Title', description: '<p>Body</p>' };
        await controller.save(slug, input);
        expect(pages.save).toHaveBeenCalledWith(expected);
        pages.read.mockResolvedValue(input);
        expect((await controller.read(slug)).data).toEqual(expected);
        expect(pages.read).toHaveBeenCalledWith(slug);
    });

    it('distinguishes unpublished pages from read errors', async () => {
        pages.read.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('offline'));
        expect((await controller.read(PolicySlug.PRIVACY_POLICY)).data).toBeNull();
        await expect(controller.read(PolicySlug.PRIVACY_POLICY)).rejects.toThrow('offline');
    });

    it('rejects empty editor markup', async () => {
        await expect(controller.save(PolicySlug.TERMS_CONDITIONS, { title: 'Terms', description: '<p>&nbsp;<br></p>' }))
            .rejects.toThrow(BadRequestException);
        expect(pages.save).not.toHaveBeenCalled();
    });
});
