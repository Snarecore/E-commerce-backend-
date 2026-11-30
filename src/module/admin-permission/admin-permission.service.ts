import {
    BadRequestException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PERMISSION_CATALOG, isKnownPermission } from '../../common/permissions/permission-catalog';
import { Role } from '../../enums/role.enum';
import { ResponseUtils } from '../../utils/response.utils';
import { User } from '../user/entities/user.entity';

/** How long a permission lookup is trusted before the DB is asked again. Updates evict immediately. */
const CACHE_TTL_MS = 30 * 1000;
const MAX_CACHE_ENTRIES = 5_000;

interface CacheEntry {
    permissions: ReadonlySet<string> | null;
    expiresAt: number;
}

export interface AdminAccessRow {
    id: string;
    name: string;
    email: string;
    phone: string;
    role: Role;
    unrestricted: boolean;
    permissions: string[];
}

@Injectable()
export class AdminPermissionService {
    private readonly cache = new Map<string, CacheEntry>();

    constructor(private readonly dataSource: DataSource) {}

    /**
     * The admin's granted keys, or null when the admin is unrestricted.
     * A user who is not an admin (or no longer exists) gets an empty set.
     */
    async getPermissions(userId: string): Promise<ReadonlySet<string> | null> {
        const cached = this.cache.get(userId);
        if (cached && cached.expiresAt > Date.now()) return cached.permissions;

        const user = await this.dataSource
            .getRepository(User)
            .createQueryBuilder('u')
            .select(['u.id', 'u.role'])
            .addSelect('u.permissions')
            .where('u.id = :id', { id: userId })
            .andWhere('u.isDeleted = false')
            .getOne();

        let permissions: ReadonlySet<string> | null;
        if (!user || user.role !== Role.ADMIN) permissions = new Set();
        else if (user.permissions === null || user.permissions === undefined) permissions = null;
        else permissions = new Set(user.permissions.filter(isKnownPermission));

        this.setCache(userId, permissions);
        return permissions;
    }

    async hasPermission(userId: string, key: string): Promise<boolean> {
        const granted = await this.getPermissions(userId);
        return granted === null || granted.has(key);
    }

    async assertPermission(userId: string, key: string): Promise<void> {
        if (!(await this.hasPermission(userId, key))) {
            throw new ForbiddenException(`Access denied. Missing permission: ${key}`);
        }
    }

    getCatalog() {
        return ResponseUtils.successResponseHandler(
            200,
            'Permission catalog',
            'data',
            PERMISSION_CATALOG
        );
    }

    async getMyAccess(userId: string) {
        const granted = await this.getPermissions(userId);
        return ResponseUtils.successResponseHandler(200, 'Your access', 'data', {
            unrestricted: granted === null,
            permissions: granted ? Array.from(granted) : [],
        });
    }

    async listAdmins() {
        const admins = await this.dataSource
            .getRepository(User)
            .createQueryBuilder('u')
            .select(['u.id', 'u.name', 'u.email', 'u.phone', 'u.role', 'u.createdAt'])
            .addSelect('u.permissions')
            .where('u.role = :role', { role: Role.ADMIN })
            .andWhere('u.isDeleted = false')
            .orderBy('u.createdAt', 'DESC')
            .getMany();

        const rows: AdminAccessRow[] = admins.map((a) => this.toRow(a));
        return ResponseUtils.successResponseHandler(200, 'Admin access list', 'data', rows);
    }

    /**
     * Sets an admin's permission set. Guards against privilege escalation:
     * - nobody changes their own access (no self-promotion, no accidental self-lockout);
     * - a restricted admin can only grant keys they hold, and cannot make anyone unrestricted;
     * - a restricted admin cannot touch an admin who has more access than they do (no lockout
     *   of the owner by a junior admin).
     */
    async updateAdminPermissions(actorId: string, targetId: string, permissions: string[] | null) {
        if (actorId === targetId) {
            throw new ForbiddenException('You cannot change your own permissions.');
        }

        const repo = this.dataSource.getRepository(User);
        const target = await repo.findOne({ where: { id: targetId, isDeleted: false } });
        if (!target) throw new NotFoundException('Admin not found.');
        if (target.role !== Role.ADMIN)
            throw new BadRequestException('Permissions can only be assigned to admins.');

        let next: string[] | null = null;
        if (permissions !== null) {
            const unique = Array.from(new Set(permissions));
            const unknown = unique.filter((k) => !isKnownPermission(k));
            if (unknown.length)
                throw new BadRequestException(`Unknown permission: ${unknown.join(', ')}`);
            next = unique.sort();
        }

        const actorGrants = await this.getPermissions(actorId);
        this.assertCanManageAdmin(actorGrants, target.permissions ?? null);
        if (actorGrants !== null) {
            if (next === null) {
                throw new ForbiddenException(
                    'Only an unrestricted admin can grant unrestricted access.'
                );
            }
            const beyond = next.filter((k) => !actorGrants.has(k));
            if (beyond.length) {
                throw new ForbiddenException(
                    `You cannot grant permissions you do not have: ${beyond.join(', ')}`
                );
            }
        }

        await repo.update({ id: targetId }, { permissions: next });
        this.cache.delete(targetId);

        target.permissions = next;
        return ResponseUtils.successResponseHandler(
            200,
            'Permissions updated successfully.',
            'data',
            this.toRow(target)
        );
    }

    /** Deleting an admin needs admins:delete; deleting a customer needs users:delete. */
    async assertCanDeleteUser(actorId: string, targetId: string): Promise<void> {
        const target = await this.dataSource
            .getRepository(User)
            .createQueryBuilder('u')
            .select(['u.id', 'u.role'])
            .addSelect('u.permissions')
            .where('u.id = :id', { id: targetId })
            .getOne();
        if (!target) return; // the service reports not-found
        await this.assertPermission(
            actorId,
            target.role === Role.ADMIN ? 'admins:delete' : 'users:delete'
        );
        if (target.role === Role.ADMIN) {
            if (actorId === targetId) {
                throw new ForbiddenException('You cannot delete your own admin account.');
            }
            this.assertCanManageAdmin(await this.getPermissions(actorId), target.permissions ?? null);
        }
    }

    /**
     * A restricted admin may only manage admins whose access is within their own: never an
     * unrestricted admin, and never one holding a key the actor lacks. Unrestricted admins may
     * manage anyone.
     */
    private assertCanManageAdmin(
        actorGrants: ReadonlySet<string> | null,
        targetPermissions: string[] | null
    ): void {
        if (actorGrants === null) return;
        if (targetPermissions === null) {
            throw new ForbiddenException('Only an unrestricted admin can manage an unrestricted admin.');
        }
        const beyond = targetPermissions.filter((k) => isKnownPermission(k) && !actorGrants.has(k));
        if (beyond.length) {
            throw new ForbiddenException(
                `You cannot manage an admin who has access you do not have: ${beyond.join(', ')}`
            );
        }
    }

    evict(userId: string): void {
        this.cache.delete(userId);
    }

    private toRow(user: User): AdminAccessRow {
        const perms = user.permissions ?? null;
        return {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: user.role,
            unrestricted: perms === null,
            permissions: perms ?? [],
        };
    }

    private setCache(userId: string, permissions: ReadonlySet<string> | null): void {
        this.cache.delete(userId);
        if (this.cache.size >= MAX_CACHE_ENTRIES) {
            const oldest = this.cache.keys().next();
            if (!oldest.done) this.cache.delete(oldest.value);
        }
        this.cache.set(userId, { permissions, expiresAt: Date.now() + CACHE_TTL_MS });
    }
}
