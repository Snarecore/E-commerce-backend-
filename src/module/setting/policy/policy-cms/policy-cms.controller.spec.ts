import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA, VERSION_METADATA } from '@nestjs/common/constants';
import { getMetadataArgsStorage } from 'typeorm';
import { IS_PUBLIC_KEY } from '../../../../decorators/public.decorator';
import { ROLES_KEY } from '../../../../decorators/role.decorator';
import { PERMISSION_MODULE_KEY } from '../../../../decorators/permission.decorator';
import { JwtAuthGuard } from '../../../../guards/jwt-auth.guard';
import { RolesGuard } from '../../../../guards/role.guard';
import { Role } from '../../../../enums/role.enum';
import { createPolicyCmsController } from './policy-cms.controller';
import { POLICY_CMS_SLOTS } from './policy-cms.slots';
import { PolicyCmsService } from './policy-cms.service';
import { UpdatePolicyCmsDto } from './dto/update-policy-cms.dto';

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

describe('Policy CMS consolidation', () => {
	it('keeps all twelve legacy routes and tables', () => {
		const expected = NUMBERS.map((n) => `policy-${n}-cms`);
		expect(POLICY_CMS_SLOTS.map((s) => s.path)).toEqual(expected);

		const tables = getMetadataArgsStorage().tables;
		for (const slot of POLICY_CMS_SLOTS) {
			expect(tables.find((t) => t.target === slot.entity)?.name).toBe(slot.path);
		}
	});

	it.each(POLICY_CMS_SLOTS.map((s) => [s.path, s] as const))('%s controller keeps path, guards and permissions', (_path, slot) => {
		const ctrl = createPolicyCmsController(slot);
		const proto = ctrl.prototype as Record<string, unknown>;

		expect(ctrl.name).toBe(`${slot.entity.name}Controller`);
		expect(Reflect.getMetadata(PATH_METADATA, ctrl)).toBe(slot.path);
		expect(Reflect.getMetadata(VERSION_METADATA, ctrl)).toBe('1');
		expect(Reflect.getMetadata(PERMISSION_MODULE_KEY, ctrl)).toEqual({ module: 'policy', methodMap: { POST: 'update' } });

		const post = proto.updateOrCreateData as object;
		expect(Reflect.getMetadata(METHOD_METADATA, post)).toBe(RequestMethod.POST);
		expect(Reflect.getMetadata(PATH_METADATA, post)).toBe('/');
		expect(Reflect.getMetadata(GUARDS_METADATA, post)).toEqual([JwtAuthGuard, RolesGuard]);
		expect(Reflect.getMetadata(ROLES_KEY, post)).toEqual([Role.ADMIN]);
		expect(Reflect.getMetadata('design:paramtypes', ctrl.prototype, 'updateOrCreateData')).toEqual([UpdatePolicyCmsDto]);
		expect(Reflect.getMetadata(ROUTE_ARGS_METADATA, ctrl, 'updateOrCreateData')).toBeDefined();

		const get = proto.findAll as object;
		expect(Reflect.getMetadata(METHOD_METADATA, get)).toBe(RequestMethod.GET);
		expect(Reflect.getMetadata(IS_PUBLIC_KEY, get)).toBe(true);
	});

	describe('PolicyCmsService', () => {
		const repo = { findOneByQuery: jest.fn(), create: jest.fn(), update: jest.fn(), findAll: jest.fn() };
		const service = new PolicyCmsService(repo as never);
		beforeEach(() => jest.resetAllMocks());

		it('creates the row when none exists', async () => {
			repo.findOneByQuery.mockResolvedValue(null);
			repo.create.mockResolvedValue({ id: 'a', title: 't' });
			await expect(service.updateOrCreateData({ title: 't' })).resolves.toMatchObject({ statusCode: 201 });
			expect(repo.update).not.toHaveBeenCalled();
		});

		it('updates the existing row', async () => {
			repo.findOneByQuery.mockResolvedValue({ id: 'a' });
			repo.update.mockResolvedValue({ id: 'a', title: 'n' });
			await expect(service.updateOrCreateData({ title: 'n' })).resolves.toMatchObject({ statusCode: 200 });
			expect(repo.update).toHaveBeenCalledWith('a', { title: 'n' });
		});

		it('returns the first row without meta fields, or null', async () => {
			repo.findAll.mockResolvedValue([{ id: 'a', title: 't', description: 'd', createdAt: 1, updatedAt: 2, isDeleted: false }]);
			const res = (await service.findAll()) as unknown as { data: Record<string, unknown> };
			expect(res.data).toEqual({ id: 'a', title: 't', description: 'd' });
			repo.findAll.mockResolvedValue([]);
			expect(((await service.findAll()) as unknown as { data: unknown }).data).toBeNull();
		});
	});
});
