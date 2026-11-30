import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RolesService } from './roles.service';
import { Roles } from './entities/role.entity';
import { User } from '../user/entities/user.entity';
import { AdminPermissionService, Grants } from '../admin-permission/admin-permission.service';

interface RoleRow {
    id: string;
    name: string;
    description?: string | null;
    permissions: string[] | null;
    isDeleted?: boolean;
}

function setup(opts: { roles: RoleRow[]; actorGrants: Grants; actorRoleId?: string | null; assigned?: Record<string, number> }) {
    const roles = opts.roles.map((r) => ({ isDeleted: false, description: null, ...r }));
    const assigned = opts.assigned ?? {};

    const manager: any = {
        findOne: jest.fn(async (entity: unknown, q: { where: { id: string } }) => {
            if (entity === Roles) return roles.find((r) => r.id === q.where.id && !r.isDeleted) ?? null;
            if (entity === User) return { id: q.where.id, adminRoleId: opts.actorRoleId ?? null };
            return null;
        }),
        create: (_: unknown, data: Partial<RoleRow>) => ({ ...data }),
        save: jest.fn(async (row: RoleRow) => {
            if (!row.id) {
                row.id = `new-${roles.length}`;
                roles.push(row as any);
            }
            return row;
        }),
        delete: jest.fn(async (_: unknown, where: { id: string }) => {
            roles.splice(roles.findIndex((r) => r.id === where.id), 1);
        }),
        getRepository: (entity: unknown) => {
            if (entity === Roles) {
                let name = '';
                const qb: any = {
                    where: (_: string, p: { name: string }) => ((name = p.name), qb),
                    getOne: async () => roles.find((r) => r.name.toLowerCase() === name.toLowerCase()) ?? null,
                };
                return { createQueryBuilder: () => qb, find: async () => roles.filter((r) => !r.isDeleted) };
            }
            let only: string | undefined;
            const qb: any = {
                select: () => qb,
                addSelect: () => qb,
                where: () => qb,
                groupBy: () => qb,
                andWhere: (_: string, p?: { roleId?: string }) => ((only = p?.roleId ?? only), qb),
                getRawMany: async () =>
                    Object.entries(assigned)
                        .filter(([id]) => !only || id === only)
                        .map(([roleId, count]) => ({ roleId, count: String(count) })),
            };
            return { createQueryBuilder: () => qb };
        },
    };
    const ds = {
        manager,
        getRepository: (e: unknown) => manager.getRepository(e),
        transaction: async (cb: (m: unknown) => unknown) => cb(manager),
    } as unknown as DataSource;

    const access = new AdminPermissionService({} as DataSource);
    jest.spyOn(access, 'getFreshGrants').mockResolvedValue(opts.actorGrants);
    const evictAll = jest.spyOn(access, 'evictAll');
    return { service: new RolesService(ds, access), roles, manager, evictAll };
}

const ORDERS: RoleRow = { id: 'r-orders', name: 'Order Manager', permissions: ['orders:read', 'orders:update'] };
const PAYMENTS: RoleRow = { id: 'r-pay', name: 'Payments', permissions: ['payments:read', 'payments:update'] };
const STAFF_GRANTS = new Set(['role_management:update', 'orders:read', 'orders:update']);

describe('RolesService', () => {
    it('lists roles with how many admins hold each', async () => {
        const { service } = setup({ roles: [ORDERS, PAYMENTS], actorGrants: null, assigned: { 'r-orders': 2 } });
        const { data } = await service.findAll();
        expect(data).toEqual([
            expect.objectContaining({ id: 'r-orders', adminCount: 2, permissions: ['orders:read', 'orders:update'] }),
            expect.objectContaining({ id: 'r-pay', adminCount: 0 }),
        ]);
    });

    describe('create', () => {
        it('creates a role with validated, de-duplicated keys', async () => {
            const { service } = setup({ roles: [], actorGrants: null });
            const { data } = await service.create('owner', {
                name: 'Support',
                permissions: ['orders:read', 'orders:read'],
            });
            expect(data).toMatchObject({ name: 'Support', permissions: ['orders:read'], adminCount: 0 });
        });

        it('rejects unknown keys, duplicate names, and roles beyond a restricted creator', async () => {
            const { service } = setup({ roles: [ORDERS], actorGrants: STAFF_GRANTS });
            await expect(service.create('mgr', { name: 'X', permissions: ['nope:read'] })).rejects.toThrow(BadRequestException);
            await expect(service.create('mgr', { name: 'order manager', permissions: [] })).rejects.toThrow(ConflictException);
            await expect(service.create('mgr', { name: 'Refunds', permissions: ['payments:update'] })).rejects.toThrow(
                ForbiddenException
            );
        });
    });

    describe('update', () => {
        it('clears every cached permission when a role changes its keys', async () => {
            const { service, evictAll } = setup({ roles: [ORDERS], actorGrants: null });
            const { data } = await service.update('owner', 'r-orders', { permissions: ['orders:read'] });
            expect(data?.permissions).toEqual(["orders:read"]);
            expect(evictAll).toHaveBeenCalled();
        });

        it('does not clear the cache for a rename only', async () => {
            const { service, evictAll } = setup({ roles: [ORDERS], actorGrants: null });
            await service.update('owner', 'r-orders', { name: 'Orders' });
            expect(evictAll).not.toHaveBeenCalled();
        });

        it('stops a restricted admin editing their own role or a broader role, or widening one', async () => {
            const own = setup({ roles: [ORDERS], actorGrants: STAFF_GRANTS, actorRoleId: 'r-orders' });
            await expect(own.service.update('mgr', 'r-orders', { name: 'Mine' })).rejects.toThrow(ForbiddenException);

            const broader = setup({ roles: [PAYMENTS], actorGrants: STAFF_GRANTS });
            await expect(broader.service.update('mgr', 'r-pay', { name: 'P' })).rejects.toThrow(ForbiddenException);

            const widen = setup({ roles: [ORDERS], actorGrants: STAFF_GRANTS });
            await expect(
                widen.service.update('mgr', 'r-orders', { permissions: ['orders:read', 'payments:update'] })
            ).rejects.toThrow(ForbiddenException);
        });

        it('404s for a missing role', async () => {
            const { service } = setup({ roles: [], actorGrants: null });
            await expect(service.update('owner', 'nope', { name: 'X' })).rejects.toThrow(NotFoundException);
        });
    });

    describe('remove', () => {
        it('refuses to delete a role that is still assigned', async () => {
            const { service, manager } = setup({ roles: [ORDERS], actorGrants: null, assigned: { 'r-orders': 3 } });
            await expect(service.remove('owner', 'r-orders')).rejects.toThrow(ConflictException);
            expect(manager.delete).not.toHaveBeenCalled();
        });

        it('deletes an unassigned role within the actor access', async () => {
            const { service, roles } = setup({ roles: [ORDERS], actorGrants: STAFF_GRANTS });
            await expect(service.remove('mgr', 'r-orders')).resolves.toMatchObject({ data: { deleted: true } });
            expect(roles).toHaveLength(0);
        });

        it('stops a restricted admin deleting a broader role', async () => {
            const { service } = setup({ roles: [PAYMENTS], actorGrants: STAFF_GRANTS });
            await expect(service.remove('mgr', 'r-pay')).rejects.toThrow(ForbiddenException);
        });
    });
});
