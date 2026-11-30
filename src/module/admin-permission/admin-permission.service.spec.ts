import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AdminPermissionService } from './admin-permission.service';
import { Role } from '../../enums/role.enum';

interface Row {
    id: string;
    role: Role;
    permissions: string[] | null;
    isDeleted?: boolean;
    name?: string;
}

function makeService(rows: Row[]) {
    const byId = (id: string) => rows.find((r) => r.id === id && !r.isDeleted) ?? null;
    let currentId = '';
    const qb: any = {
        select: () => qb,
        addSelect: () => qb,
        where: (_: string, p: { id: string }) => ((currentId = p.id), qb),
        andWhere: () => qb,
        getOne: async () => byId(currentId),
    };
    const update = jest.fn(async ({ id }: { id: string }, patch: Partial<Row>) => {
        Object.assign(byId(id)!, patch);
    });
    const repo = {
        createQueryBuilder: () => qb,
        findOne: async ({ where }: { where: { id: string } }) => byId(where.id),
        update,
    };
    const ds = { getRepository: () => repo } as unknown as DataSource;
    return { service: new AdminPermissionService(ds), update };
}

describe('AdminPermissionService', () => {
    it('treats null permissions as unrestricted and filters unknown stored keys', async () => {
        const { service } = makeService([
            { id: 'root', role: Role.ADMIN, permissions: null },
            { id: 'r', role: Role.ADMIN, permissions: ['product:read', 'bogus:read'] },
        ]);
        await expect(service.getPermissions('root')).resolves.toBeNull();
        await expect(service.getPermissions('r')).resolves.toEqual(new Set(['product:read']));
    });

    it('gives customers and deleted users no permissions', async () => {
        const { service } = makeService([
            { id: 'c', role: Role.CUSTOMER, permissions: null },
            { id: 'gone', role: Role.ADMIN, permissions: null, isDeleted: true },
        ]);
        await expect(service.getPermissions('c')).resolves.toEqual(new Set());
        await expect(service.getPermissions('gone')).resolves.toEqual(new Set());
    });

    it('forbids changing your own permissions', async () => {
        const { service } = makeService([{ id: 'root', role: Role.ADMIN, permissions: null }]);
        await expect(service.updateAdminPermissions('root', 'root', [])).rejects.toThrow(
            ForbiddenException
        );
    });

    it('rejects unknown keys and non-admin targets', async () => {
        const { service } = makeService([
            { id: 'root', role: Role.ADMIN, permissions: null },
            { id: 'a', role: Role.ADMIN, permissions: [] },
            { id: 'c', role: Role.CUSTOMER, permissions: null },
        ]);
        await expect(service.updateAdminPermissions('root', 'a', ['nope:read'])).rejects.toThrow(
            BadRequestException
        );
        await expect(service.updateAdminPermissions('root', 'c', ['product:read'])).rejects.toThrow(
            BadRequestException
        );
    });

    it('stops a restricted admin from granting beyond their own access or unrestricted access', async () => {
        const { service } = makeService([
            { id: 'mgr', role: Role.ADMIN, permissions: ['role_management:update', 'orders:read'] },
            { id: 'a', role: Role.ADMIN, permissions: [] },
        ]);
        await expect(
            service.updateAdminPermissions('mgr', 'a', ['orders:read'])
        ).resolves.toBeDefined();
        await expect(
            service.updateAdminPermissions('mgr', 'a', ['product:delete'])
        ).rejects.toThrow(ForbiddenException);
        await expect(service.updateAdminPermissions('mgr', 'a', null)).rejects.toThrow(
            ForbiddenException
        );
    });

    it('evicts the cache so a revoke applies on the next request', async () => {
        const { service, update } = makeService([
            { id: 'root', role: Role.ADMIN, permissions: null },
            { id: 'a', role: Role.ADMIN, permissions: ['product:read'] },
        ]);
        await service.getPermissions('a');
        await service.updateAdminPermissions('root', 'a', []);
        expect(update).toHaveBeenCalledWith({ id: 'a' }, { permissions: [] });
        await expect(service.getPermissions('a')).resolves.toEqual(new Set());
    });

    it('requires admins:delete to delete an admin and users:delete for a customer', async () => {
        const { service } = makeService([
            { id: 'u', role: Role.ADMIN, permissions: ['users:delete'] },
            { id: 'a', role: Role.ADMIN, permissions: null },
            { id: 'c', role: Role.CUSTOMER, permissions: null },
        ]);
        await expect(service.assertCanDeleteUser('u', 'c')).resolves.toBeUndefined();
        await expect(service.assertCanDeleteUser('u', 'a')).rejects.toThrow(ForbiddenException);
    });
});
