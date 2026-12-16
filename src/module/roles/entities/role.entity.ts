import { AbstractEntity } from '../../../database/abstract.entity';
import { Column, Entity, Index } from 'typeorm';

/**
 * A named admin role (e.g. "Order Manager") and the permission keys it grants
 * (`module:action`, see common/permissions/permission-catalog.ts). Admins get access by being
 * assigned a role; super admins bypass roles entirely (user.isSuperAdmin).
 */
@Entity('roles')
@Index('UQ_roles_name', ['name'], { unique: true })
export class Roles extends AbstractEntity {
	@Column({ type: 'varchar' })
	name: string;

	@Column({ type: 'varchar', length: 255, nullable: true })
	description: string | null;

	/** Granted permission keys. NULL is read as no permissions, never as "everything". */
	@Column({ type: 'json', nullable: true })
	permissions: string[] | null;
}
