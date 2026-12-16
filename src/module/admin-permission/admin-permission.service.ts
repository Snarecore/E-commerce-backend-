import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { PERMISSION_CATALOG, isKnownPermission } from '../../common/permissions/permission-catalog';
import { Role } from '../../enums/role.enum';
import { ResponseUtils } from '../../utils/response.utils';
import { User } from '../user/entities/user.entity';
import { Roles } from '../roles/entities/role.entity';

/** How long a permission lookup is trusted before the DB is asked again. Changes evict immediately. */
const CACHE_TTL_MS = 30 * 1000;
const MAX_CACHE_ENTRIES = 5_000;

/** A set of granted keys, or null for a super admin (every permission). */
export type Grants = ReadonlySet<string> | null;

interface CacheEntry {
    grants: Grants;
    expiresAt: number;
}

export interface AdminAccessRow {
    id: string;
    name: string;
    email: string;
    phone: string;
    superAdmin: boolean;
    role: { id: string; name: string } | null;
    /** Effective keys (empty for a super admin, who has all of them). */
    permissions: string[];
}

/** What an admin's access should become: full access, a role, or nothing. */
export type AccessAssignment = { superAdmin: true } | { superAdmin?: false; roleId: string | null };

interface AccessRecord {
    id: string;
    role: Role;
    isSuperAdmin: boolean;
    adminRoleId: string | null;
    rolePermissions: string[] | null;
    roleName: string | null;
}

/**
 * Role-based access control for admins.
 *
 * Effective access: super admin => every permission; otherwise the assigned role's keys;
 * no role => nothing. Nothing is implicit: a missing value never means full access.
 *
 * Escalation rules enforced here (the admin panel only reflects them):
 * - nobody changes their own access or deletes their own admin account;
 * - only a super admin can create a super admin or manage one;
 * - a restricted admin can only manage admins, and grant roles, within their own access;
 * - the last super admin cannot be demoted or deleted.
 */
@Injectable()
export class AdminPermissionService {
    private readonly cache = new Map<string, CacheEntry>();

    constructor(private readonly dataSource: DataSource) {}

    // ---------------------------------------------------------------- lookups

    /** Cached effective grants used by PermissionsGuard on every admin request. */
    async getPermissions(userId: string): Promise<Grants> {
        const cached = this.cache.get(userId);
        if (cached && cached.expiresAt > Date.now()) return cached.grants;

        const grants = this.toGrants(await this.loadAccess(userId));
        this.setCache(userId, grants);
        return grants;
    }

    async hasPermission(userId: string, key: string): Promise<boolean> {
        const grants = await this.getPermissions(userId);
        return grants === null || grants.has(key);
    }

    async assertPermission(userId: string, key: string): Promise<void> {
        if (!(await this.hasPermission(userId, key))) {
            throw new ForbiddenException(`Access denied. Missing permission: ${key}`);
        }
    }

    getCatalog() {
        return ResponseUtils.successResponseHandler(200, 'Permission catalog', 'data', PERMISSION_CATALOG);
    }

    async getMyAccess(userId: string) {
        const record = await this.loadAccess(userId);
        const grants = this.toGrants(record);
        return ResponseUtils.successResponseHandler(200, 'Your access', 'data', {
            superAdmin: grants === null,
            role: record?.adminRoleId && record.roleName ? { id: record.adminRoleId, name: record.roleName } : null,
            permissions: grants ? Array.from(grants).sort() : [],
        });
    }

    async listAdmins() {
        const admins = await this.dataSource
            .getRepository(User)
            .createQueryBuilder('u')
            .leftJoin('u.adminRole', 'r', 'r.isDeleted = false')
            .select(['u.id', 'u.name', 'u.email', 'u.phone', 'u.isSuperAdmin', 'u.adminRoleId', 'u.createdAt'])
            .addSelect(['r.id', 'r.name', 'r.permissions'])
            .where('u.role = :role', { role: Role.ADMIN })
            .andWhere('u.isDeleted = false')
            .orderBy('u.createdAt', 'DESC')
            .getMany();

        const rows: AdminAccessRow[] = admins.map((a) => ({
            id: a.id,
            name: a.name,
            email: a.email,
            phone: a.phone,
            superAdmin: Boolean(a.isSuperAdmin),
            role: !a.isSuperAdmin && a.adminRole ? { id: a.adminRole.id, name: a.adminRole.name } : null,
            permissions: a.isSuperAdmin ? [] : this.cleanKeys(a.adminRole?.permissions),
        }));
        return ResponseUtils.successResponseHandler(200, 'Admin access list', 'data', rows);
    }

    // ---------------------------------------------------------------- admin access changes

    /** Assigns a role, full access, or no access to an existing admin. */
    async updateAdminAccess(actorId: string, targetId: string, assignment: AccessAssignment) {
        if (actorId === targetId) {
            throw new ForbiddenException('You cannot change your own access.');
        }

        return this.dataSource.transaction(async (manager) => {
            // Serialise concurrent changes to the same admin (plain row lock, no join).
            await manager.findOne(User, { where: { id: targetId }, select: ['id'], lock: { mode: 'pessimistic_write' } });
            const target = await this.loadAccess(targetId, manager);
            if (!target) throw new NotFoundException('Admin not found.');
            if (target.role !== Role.ADMIN) {
                throw new BadRequestException('Access can only be assigned to admins.');
            }

            const actorGrants = this.toGrants(await this.loadAccess(actorId, manager));
            this.assertCanManageAdmin(actorGrants, this.toGrants(target));
            const next = await this.resolveAssignment(actorGrants, assignment, manager);

            if (target.isSuperAdmin && !next.isSuperAdmin) {
                await this.assertAnotherSuperAdmin(targetId, manager);
            }

            await manager.update(User, { id: targetId }, next);
            this.cache.delete(targetId);

            const updated = await this.loadAccess(targetId, manager);
            return ResponseUtils.successResponseHandler(200, 'Access updated successfully.', 'data', {
                id: targetId,
                superAdmin: next.isSuperAdmin,
                role: updated?.adminRoleId && updated.roleName ? { id: updated.adminRoleId, name: updated.roleName } : null,
                permissions: next.isSuperAdmin ? [] : this.cleanKeys(updated?.rolePermissions),
            });
        });
    }

    /**
     * Validates the access a new admin is created with and returns the columns to store.
     * Without an explicit role or super admin flag, a new admin gets no access.
     */
    async resolveAccessForNewAdmin(
        actorId: string,
        assignment: { superAdmin?: boolean; roleId?: string | null }
    ): Promise<{ isSuperAdmin: boolean; adminRoleId: string | null }> {
        const actorGrants = await this.getFreshGrants(actorId);
        return this.resolveAssignment(
            actorGrants,
            assignment.superAdmin ? { superAdmin: true } : { roleId: assignment.roleId ?? null },
            this.dataSource.manager
        );
    }

    /** Deleting an admin needs admins:delete; deleting a customer needs users:delete. */
    async assertCanDeleteUser(actorId: string, targetId: string): Promise<void> {
        const target = await this.loadAccess(targetId);
        if (!target) return; // the service reports not-found
        await this.assertPermission(actorId, target.role === Role.ADMIN ? 'admins:delete' : 'users:delete');
        if (target.role !== Role.ADMIN) return;

        if (actorId === targetId) {
            throw new ForbiddenException('You cannot delete your own admin account.');
        }
        this.assertCanManageAdmin(await this.getFreshGrants(actorId), this.toGrants(target));
        if (target.isSuperAdmin) await this.assertAnotherSuperAdmin(targetId, this.dataSource.manager);
    }

    // ---------------------------------------------------------------- shared rules (also used by roles)

    /** Uncached grants, for decisions that change access. */
    async getFreshGrants(userId: string, manager?: EntityManager): Promise<Grants> {
        return this.toGrants(await this.loadAccess(userId, manager));
    }

    /**
     * A restricted admin may only act on access within their own: never on a super admin, never
     * on a set holding a key they lack. Super admins may act on anything.
     */
    assertWithinGrants(actorGrants: Grants, keys: Iterable<string> | null, what: string): void {
        if (actorGrants === null) return;
        if (keys === null) {
            throw new ForbiddenException(`Only a super admin can manage ${what} with full access.`);
        }
        const beyond = [...keys].filter((k) => isKnownPermission(k) && !actorGrants.has(k));
        if (beyond.length) {
            throw new ForbiddenException(`You cannot manage ${what} with access you do not have: ${beyond.join(', ')}`);
        }
    }

    /** Validates permission keys and returns them sorted and de-duplicated. */
    normalizeKeys(keys: string[]): string[] {
        const unique = Array.from(new Set(keys));
        const unknown = unique.filter((k) => !isKnownPermission(k));
        if (unknown.length) throw new BadRequestException(`Unknown permission: ${unknown.join(', ')}`);
        return unique.sort();
    }

    /** Role permissions changed: every admin holding it must be re-read. */
    evictAll(): void {
        this.cache.clear();
    }

    evict(userId: string): void {
        this.cache.delete(userId);
    }

    // ---------------------------------------------------------------- internals

    private assertCanManageAdmin(actorGrants: Grants, targetGrants: Grants): void {
        this.assertWithinGrants(actorGrants, targetGrants, 'an admin');
    }

    private async resolveAssignment(
        actorGrants: Grants,
        assignment: AccessAssignment,
        manager: EntityManager
    ): Promise<{ isSuperAdmin: boolean; adminRoleId: string | null }> {
        if (assignment.superAdmin === true) {
            if (actorGrants !== null) {
                throw new ForbiddenException('Only a super admin can grant super admin access.');
            }
            return { isSuperAdmin: true, adminRoleId: null };
        }

        const roleId = assignment.roleId ?? null;
        if (roleId === null) return { isSuperAdmin: false, adminRoleId: null };

        const role = await manager.findOne(Roles, { where: { id: roleId, isDeleted: false } });
        if (!role) throw new BadRequestException('Role not found.');
        this.assertWithinGrants(actorGrants, this.cleanKeys(role.permissions), 'a role');
        return { isSuperAdmin: false, adminRoleId: role.id };
    }

    private async assertAnotherSuperAdmin(excludeUserId: string, manager: EntityManager): Promise<void> {
        const others = await manager
            .getRepository(User)
            .createQueryBuilder('u')
            .where('u.role = :role', { role: Role.ADMIN })
            .andWhere('u.isSuperAdmin = true')
            .andWhere('u.isDeleted = false')
            .andWhere('u.id != :id', { id: excludeUserId })
            .getCount();
        if (others === 0) {
            throw new ConflictException('This is the last super admin. Make another admin super admin first.');
        }
    }

    private async loadAccess(userId: string, manager?: EntityManager): Promise<AccessRecord | null> {
        const em = manager ?? this.dataSource.manager;
        const qb = em
            .getRepository(User)
            .createQueryBuilder('u')
            .leftJoin('u.adminRole', 'r', 'r.isDeleted = false')
            .select(['u.id', 'u.role', 'u.isSuperAdmin', 'u.adminRoleId'])
            .addSelect(['r.id', 'r.name', 'r.permissions'])
            .where('u.id = :id', { id: userId })
            .andWhere('u.isDeleted = false');
        const user = await qb.getOne();
        if (!user) return null;
        return {
            id: user.id,
            role: user.role,
            isSuperAdmin: Boolean(user.isSuperAdmin),
            adminRoleId: user.adminRole ? user.adminRole.id : null,
            rolePermissions: user.adminRole?.permissions ?? null,
            roleName: user.adminRole?.name ?? null,
        };
    }

    private toGrants(record: AccessRecord | null): Grants {
        if (!record || record.role !== Role.ADMIN) return new Set();
        if (record.isSuperAdmin) return null;
        return new Set(this.cleanKeys(record.rolePermissions));
    }

    private cleanKeys(keys: string[] | null | undefined): string[] {
        return Array.isArray(keys) ? keys.filter(isKnownPermission) : [];
    }

    private setCache(userId: string, grants: Grants): void {
        this.cache.delete(userId);
        if (this.cache.size >= MAX_CACHE_ENTRIES) {
            const oldest = this.cache.keys().next();
            if (!oldest.done) this.cache.delete(oldest.value);
        }
        this.cache.set(userId, { grants, expiresAt: Date.now() + CACHE_TTL_MS });
    }
}
