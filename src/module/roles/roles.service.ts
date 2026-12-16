import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { Role } from '../../enums/role.enum';
import { ApiResponse, ResponseUtils } from '../../utils/response.utils';
import { AdminPermissionService } from '../admin-permission/admin-permission.service';
import { User } from '../user/entities/user.entity';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { Roles } from './entities/role.entity';

export interface RoleView {
	id: string;
	name: string;
	description: string | null;
	permissions: string[];
	/** Active admins currently assigned this role. */
	adminCount: number;
	createdAt: Date;
	updatedAt: Date;
}

/**
 * Admin roles: named permission sets assigned to admins.
 *
 * A restricted admin can only create, edit or delete roles within their own access, and
 * cannot edit the role they hold (no self-escalation or self-lockout). A role still assigned
 * to an admin cannot be deleted. Changing a role's permissions takes effect for every admin
 * holding it immediately (permission cache is cleared).
 */
@Injectable()
export class RolesService {
	constructor(
		private readonly dataSource: DataSource,
		private readonly access: AdminPermissionService
	) {}

	async findAll(): Promise<ApiResponse<RoleView[]>> {
		const roles = await this.dataSource.getRepository(Roles).find({
			where: { isDeleted: false },
			order: { name: 'ASC' }
		});
		const counts = await this.adminCounts(this.dataSource.manager);
		return ResponseUtils.successResponseHandler(200, 'Roles', 'data', roles.map((r) => this.toView(r, counts)));
	}

	async findOne(id: string): Promise<ApiResponse<RoleView>> {
		const role = await this.getRole(id, this.dataSource.manager);
		const counts = await this.adminCounts(this.dataSource.manager, id);
		return ResponseUtils.successResponseHandler(200, 'Role', 'data', this.toView(role, counts));
	}

	async create(actorId: string, dto: CreateRoleDto): Promise<ApiResponse<RoleView>> {
		const permissions = this.access.normalizeKeys(dto.permissions);
		this.access.assertWithinGrants(await this.access.getFreshGrants(actorId), permissions, 'a role');

		return this.dataSource.transaction(async (manager) => {
			await this.assertNameFree(dto.name, manager);
			const saved = await manager.save(
				manager.create(Roles, { name: dto.name, description: dto.description || null, permissions })
			);
			return ResponseUtils.successResponseHandler(201, 'Role created.', 'data', this.toView(saved, new Map()));
		});
	}

	async update(actorId: string, id: string, dto: UpdateRoleDto): Promise<ApiResponse<RoleView>> {
		return this.dataSource.transaction(async (manager) => {
			const role = await this.getRole(id, manager, true);
			const actorGrants = await this.access.getFreshGrants(actorId, manager);
			await this.assertNotOwnRole(actorId, actorGrants, id, manager);
			this.access.assertWithinGrants(actorGrants, this.keysOf(role), 'a role');

			if (dto.name !== undefined && dto.name !== role.name) {
				await this.assertNameFree(dto.name, manager, id);
				role.name = dto.name;
			}
			if (dto.description !== undefined) role.description = dto.description || null;

			let permissionsChanged = false;
			if (dto.permissions !== undefined) {
				const next = this.access.normalizeKeys(dto.permissions);
				this.access.assertWithinGrants(actorGrants, next, 'a role');
				permissionsChanged = next.join() !== this.keysOf(role).join();
				role.permissions = next;
			}

			const saved = await manager.save(role);
			if (permissionsChanged) this.access.evictAll();
			const counts = await this.adminCounts(manager, id);
			return ResponseUtils.successResponseHandler(200, 'Role updated.', 'data', this.toView(saved, counts));
		});
	}

	async remove(actorId: string, id: string): Promise<ApiResponse<{ deleted: boolean }>> {
		return this.dataSource.transaction(async (manager) => {
			const role = await this.getRole(id, manager, true);
			this.access.assertWithinGrants(await this.access.getFreshGrants(actorId, manager), this.keysOf(role), 'a role');

			const assigned = (await this.adminCounts(manager, id)).get(id) ?? 0;
			if (assigned > 0) {
				throw new ConflictException(
					`This role is assigned to ${assigned} admin${assigned === 1 ? '' : 's'}. Assign them another role first.`
				);
			}
			// Hard delete: the FK (ON DELETE RESTRICT) also refuses if an assignment slipped in.
			await manager.delete(Roles, { id });
			return ResponseUtils.successResponseHandler(200, 'Role deleted.', 'data', { deleted: true });
		});
	}

	private async getRole(id: string, manager: EntityManager, lock = false): Promise<Roles> {
		const role = await manager.findOne(Roles, {
			where: { id, isDeleted: false },
			...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {})
		});
		if (!role) throw new NotFoundException('Role not found.');
		return role;
	}

	private async assertNameFree(name: string, manager: EntityManager, exceptId?: string): Promise<void> {
		const existing = await manager
			.getRepository(Roles)
			.createQueryBuilder('r')
			.where('LOWER(r.name) = LOWER(:name)', { name })
			.getOne();
		if (existing && existing.id !== exceptId) throw new ConflictException('A role with this name already exists.');
	}

	/** A restricted admin may not edit the role that grants their own access. */
	private async assertNotOwnRole(
		actorId: string,
		actorGrants: ReadonlySet<string> | null,
		roleId: string,
		manager: EntityManager
	): Promise<void> {
		if (actorGrants === null) return;
		const actor = await manager.findOne(User, { where: { id: actorId }, select: ['id', 'adminRoleId'] });
		if (actor?.adminRoleId === roleId) {
			throw new ForbiddenException('You cannot edit the role that grants your own access.');
		}
	}

	private async adminCounts(manager: EntityManager, roleId?: string): Promise<Map<string, number>> {
		const qb = manager
			.getRepository(User)
			.createQueryBuilder('u')
			.select('u.adminRoleId', 'roleId')
			.addSelect('COUNT(*)', 'count')
			.where('u.role = :role', { role: Role.ADMIN })
			.andWhere('u.isDeleted = false')
			.andWhere('u.adminRoleId IS NOT NULL')
			.groupBy('u.adminRoleId');
		if (roleId) qb.andWhere('u.adminRoleId = :roleId', { roleId });
		const rows: Array<{ roleId: string; count: string }> = await qb.getRawMany();
		return new Map(rows.map((r) => [r.roleId, Number(r.count)]));
	}

	private keysOf(role: Roles): string[] {
		return Array.isArray(role.permissions) ? [...role.permissions].sort() : [];
	}

	private toView(role: Roles, counts: Map<string, number>): RoleView {
		return {
			id: role.id,
			name: role.name,
			description: role.description ?? null,
			permissions: this.keysOf(role),
			adminCount: counts.get(role.id) ?? 0,
			createdAt: role.createdAt,
			updatedAt: role.updatedAt
		};
	}
}
