import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AdminPermissionService } from './admin-permission.service';
import { Role } from '../../enums/role.enum';
import { User } from '../user/entities/user.entity';
import { Roles } from '../roles/entities/role.entity';

interface UserRow {
    id: string;
    role: Role;
    isSuperAdmin?: boolean;
    adminRoleId?: string | null;
    isDeleted?: boolean;
}
interface RoleRow {
    id: string;
    name: string;
    permissions: string[] | null;
    isDeleted?: boolean;
}

/** In-memory stand-in for the few query shapes the service uses. */
function makeService(users: UserRow[], roles: RoleRow[]) {
    const activeUser = (id: string) => users.find((u) => u.id === id && !u.isDeleted) ?? null;
    const activeRole = (id?: string | null) => roles.find((r) => r.id === id && !r.isDeleted) ?? null;
    const withRole = (u: UserRow) => ({ ...u, isSuperAdmin: Boolean(u.isSuperAdmin), adminRole: activeRole(u.adminRoleId) });

    const userQb = () => {
        const params: Record<string, unknown> = {};
        const qb: any = {
            leftJoin: () => qb,
            select: () => qb,
            addSelect: () => qb,
            orderBy: () => qb,
            where: (_: string, p?: Record<string, unknown>) => (Object.assign(params, p), qb),
            andWhere: (_: string, p?: Record<string, unknown>) => (Object.assign(params, p), qb),
            getOne: async () => {
                const u = activeUser(String(params.id));
                return u ? withRole(u) : null;
            },
            getMany: async () => users.filter((u) => u.role === Role.ADMIN && !u.isDeleted).map(withRole),
            // only used to count the other active super admins
            getCount: async () =>
                users.filter((u) => u.role === Role.ADMIN && u.isSuperAdmin && !u.isDeleted && u.id !== params.id).length,
        };
        return qb;
    };

    const update = jest.fn(async (_entity: unknown, where: { id: string }, patch: Partial<UserRow>) => {
        Object.assign(users.find((u) => u.id === where.id)!, patch);
    });
    const manager: any = {
        getRepository: () => ({ createQueryBuilder: userQb }),
        findOne: async (entity: unknown, opts: { where: { id: string } }) =>
            entity === Roles ? activeRole(opts.where.id) : entity === User ? activeUser(opts.where.id) : null,
        update,
    };
    const ds = {
        manager,
        getRepository: () => ({ createQueryBuilder: userQb }),
        transaction: async (cb: (m: unknown) => unknown) => cb(manager),
    } as unknown as DataSource;
    return { service: new AdminPermissionService(ds), update, users };
}

const ROLES: RoleRow[] = [
    { id: 'r-orders', name: 'Order Manager', permissions: ['orders:read', 'orders:update', 'bogus:read'] },
    {
        id: 'r-staff',
        name: 'Staff Manager',
        permissions: ['role_management:update', 'admins:delete', 'orders:read', 'orders:update'],
    },
    { id: 'r-payments', name: 'Payments', permissions: ['payments:read', 'payments:update'] },
];

const team = (): UserRow[] => [
    { id: 'owner', role: Role.ADMIN, isSuperAdmin: true },
    { id: 'owner2', role: Role.ADMIN, isSuperAdmin: true },
    { id: 'mgr', role: Role.ADMIN, adminRoleId: 'r-staff' },
    { id: 'ops', role: Role.ADMIN, adminRoleId: 'r-orders' },
    { id: 'pay', role: Role.ADMIN, adminRoleId: 'r-payments' },
    { id: 'none', role: Role.ADMIN },
    { id: 'cust', role: Role.CUSTOMER },
];

const find = (users: UserRow[], id: string) => users.find((u) => u.id === id)!;

describe('AdminPermissionService (role-based access)', () => {
    describe('effective grants', () => {
        it('gives a super admin every permission and a role holder exactly the role keys', async () => {
            const { service } = makeService(team(), ROLES);
            await expect(service.getPermissions('owner')).resolves.toBeNull();
            await expect(service.getPermissions('ops')).resolves.toEqual(new Set(['orders:read', 'orders:update']));
        });

        it('never treats a missing role as full access', async () => {
            const { service } = makeService(team(), ROLES);
            await expect(service.getPermissions('none')).resolves.toEqual(new Set());
            await expect(service.getPermissions('cust')).resolves.toEqual(new Set());
            await expect(service.getPermissions('ghost')).resolves.toEqual(new Set());
        });

        it('drops access when the role is soft-deleted', async () => {
            const roles = ROLES.map((r) => (r.id === 'r-orders' ? { ...r, isDeleted: true } : r));
            const { service } = makeService(team(), roles);
            await expect(service.getPermissions('ops')).resolves.toEqual(new Set());
        });
    });

    describe('updateAdminAccess', () => {
        it('forbids changing your own access', async () => {
            const { service } = makeService(team(), ROLES);
            await expect(service.updateAdminAccess('owner', 'owner', { roleId: null })).rejects.toThrow(ForbiddenException);
        });

        it('lets a super admin assign a role, super admin, or no access', async () => {
            const { service, users } = makeService(team(), ROLES);
            await service.updateAdminAccess('owner', 'none', { roleId: 'r-orders' });
            expect(find(users, 'none')).toMatchObject({ adminRoleId: 'r-orders', isSuperAdmin: false });
            await service.updateAdminAccess('owner', 'none', { superAdmin: true });
            expect(find(users, 'none')).toMatchObject({ adminRoleId: null, isSuperAdmin: true });
            await service.updateAdminAccess('owner', 'ops', { roleId: null });
            expect(find(users, 'ops')).toMatchObject({ adminRoleId: null, isSuperAdmin: false });
        });

        it('rejects unknown roles and non-admin targets', async () => {
            const { service } = makeService(team(), ROLES);
            await expect(service.updateAdminAccess('owner', 'ops', { roleId: 'missing' })).rejects.toThrow(BadRequestException);
            await expect(service.updateAdminAccess('owner', 'cust', { roleId: 'r-orders' })).rejects.toThrow(BadRequestException);
        });

        it('stops a restricted admin from granting super admin or a role beyond their access', async () => {
            const { service, update } = makeService(team(), ROLES);
            await expect(service.updateAdminAccess('mgr', 'none', { superAdmin: true })).rejects.toThrow(ForbiddenException);
            await expect(service.updateAdminAccess('mgr', 'none', { roleId: 'r-payments' })).rejects.toThrow(ForbiddenException);
            expect(update).not.toHaveBeenCalled();
        });

        it('stops a restricted admin from touching a super admin or a broader admin', async () => {
            const { service, update } = makeService(team(), ROLES);
            await expect(service.updateAdminAccess('mgr', 'owner', { roleId: null })).rejects.toThrow(ForbiddenException);
            await expect(service.updateAdminAccess('mgr', 'pay', { roleId: null })).rejects.toThrow(ForbiddenException);
            expect(update).not.toHaveBeenCalled();
        });

        it('lets a restricted admin manage admins within their own access', async () => {
            const { service, users } = makeService(team(), ROLES);
            await service.updateAdminAccess('mgr', 'ops', { roleId: null });
            await service.updateAdminAccess('mgr', 'none', { roleId: 'r-orders' });
            expect(find(users, 'ops').adminRoleId).toBeNull();
            expect(find(users, 'none').adminRoleId).toBe('r-orders');
        });

        it('always leaves a super admin: once one is demoted it can no longer act on the other', async () => {
            const { service, users } = makeService(team(), ROLES);
            await service.updateAdminAccess('owner', 'owner2', { roleId: 'r-orders' });
            expect(find(users, 'owner2').isSuperAdmin).toBe(false);
            await expect(service.updateAdminAccess('owner2', 'owner', { roleId: null })).rejects.toThrow(ForbiddenException);
            expect(find(users, 'owner').isSuperAdmin).toBe(true);
        });

        it('applies a change on the next request (cache evicted)', async () => {
            const { service } = makeService(team(), ROLES);
            await expect(service.getPermissions('ops')).resolves.toEqual(new Set(['orders:read', 'orders:update']));
            await service.updateAdminAccess('owner', 'ops', { roleId: null });
            await expect(service.getPermissions('ops')).resolves.toEqual(new Set());
        });
    });

    describe('creating an admin', () => {
        it('gives a new admin no access unless a role or super admin is chosen', async () => {
            const { service } = makeService(team(), ROLES);
            await expect(service.resolveAccessForNewAdmin('owner', {})).resolves.toEqual({
                isSuperAdmin: false,
                adminRoleId: null,
            });
            await expect(service.resolveAccessForNewAdmin('owner', { roleId: 'r-orders' })).resolves.toEqual({
                isSuperAdmin: false,
                adminRoleId: 'r-orders',
            });
            await expect(service.resolveAccessForNewAdmin('owner', { superAdmin: true })).resolves.toEqual({
                isSuperAdmin: true,
                adminRoleId: null,
            });
        });

        it('stops a restricted creator from minting a super admin or a broader role', async () => {
            const { service } = makeService(team(), ROLES);
            await expect(service.resolveAccessForNewAdmin('mgr', { superAdmin: true })).rejects.toThrow(ForbiddenException);
            await expect(service.resolveAccessForNewAdmin('mgr', { roleId: 'r-payments' })).rejects.toThrow(ForbiddenException);
        });
    });

    describe('assertCanDeleteUser', () => {
        it('needs admins:delete for admins and users:delete for customers', async () => {
            const { service } = makeService(team(), ROLES);
            await expect(service.assertCanDeleteUser('ops', 'cust')).rejects.toThrow(ForbiddenException);
            await expect(service.assertCanDeleteUser('ops', 'none')).rejects.toThrow(ForbiddenException);
        });

        it('stops deleting yourself, a super admin (as restricted) or a broader admin', async () => {
            const { service } = makeService(team(), ROLES);
            await expect(service.assertCanDeleteUser('owner', 'owner')).rejects.toThrow(ForbiddenException);
            await expect(service.assertCanDeleteUser('mgr', 'owner')).rejects.toThrow(ForbiddenException);
            await expect(service.assertCanDeleteUser('mgr', 'pay')).rejects.toThrow(ForbiddenException);
            await expect(service.assertCanDeleteUser('mgr', 'ops')).resolves.toBeUndefined();
            await expect(service.assertCanDeleteUser('owner', 'owner2')).resolves.toBeUndefined();
        });
    });

    it('validates permission keys', () => {
        const { service } = makeService(team(), ROLES);
        expect(service.normalizeKeys(['orders:read', 'orders:read', 'admins:delete'])).toEqual([
            'admins:delete',
            'orders:read',
        ]);
        expect(() => service.normalizeKeys(['nope:read'])).toThrow(BadRequestException);
    });
});
