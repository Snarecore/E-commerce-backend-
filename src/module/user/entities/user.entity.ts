import { AbstractEntity } from '../../../database/abstract.entity';
import { Role } from '../../../enums/role.enum';
import { ProductComment } from '../../inventory/product-comment/entities/product-comment.entity';
import { Orders } from '../../order/entity/order.entity';
import { Roles } from '../../roles/entities/role.entity';
import { Column, Entity, Index, JoinColumn, ManyToOne, OneToMany } from 'typeorm';

@Entity('user')
export class User extends AbstractEntity {
	@Column({ type: 'varchar', nullable: false })
	name: string;

	@Column({ type: 'varchar', nullable: false, unique: true })
	email: string;

	@Column({ type: 'varchar', nullable: false, select: false })
	password: string;

	@Column({ type: 'varchar', nullable: false })
	phone: string;

	@Column({ type: 'varchar', nullable: true, select: false })
	refreshToken: string;

	/** SHA-256 hex digest of the emailed reset code (never the code itself). */
	@Column({ type: 'varchar', length: 64, nullable: true, select: false })
	resetToken: string;

	@Column({ nullable: true, type: 'timestamp', select: false })
	resetTokenExpiry: Date;

	/** Wrong reset-code guesses against the current code. Reset to 0 whenever a new code is issued. */
	@Column({ type: 'int', nullable: false, default: 0, select: false })
	resetAttempts: number;

	/** Consecutive wrong passwords since the last successful login or lockout. */
	@Column({ type: 'int', nullable: false, default: 0, select: false })
	failedLoginAttempts: number;

	/** Password login is refused until this time (brute-force lockout). Null when not locked. */
	@Column({ type: 'timestamp', nullable: true, select: false })
	lockedUntil: Date | null;

	/**
	 * When the owner proved control of this email (Google sign-in, or a reset code sent to it).
	 * Null for accounts created from an unverified email (registration, guest checkout claim):
	 * their first verified sign-in invalidates the existing password and sessions, so whoever
	 * created the account with someone else's address loses access.
	 */
	@Column({ type: 'timestamp', nullable: true, select: false })
	emailVerifiedAt: Date | null;

	@Column({ type: 'enum', enum: Role, nullable: false })
	role: Role;

	/**
	 * Super admins have every permission and are the only admins who can create other super
	 * admins. Explicit on purpose: a missing role never means "full access". Ignored for customers.
	 */
	@Column({ type: 'boolean', default: false })
	isSuperAdmin: boolean;

	/** The admin role that grants this admin's permissions. NULL (and not super admin) = no access. */
	@Index('IDX_user_adminRoleId')
	@Column({ type: 'varchar', length: 36, nullable: true })
	adminRoleId: string | null;

	@ManyToOne(() => Roles, { nullable: true, onDelete: 'RESTRICT' })
	@JoinColumn({ name: 'adminRoleId' })
	adminRole?: Roles | null;

	@OneToMany(() => Orders, (order) => order.user)
	orders: Orders[];

	@OneToMany(() => ProductComment, (c) => c.user)
	productComments?: ProductComment[];
}
