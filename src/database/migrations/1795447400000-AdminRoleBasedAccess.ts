import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Role-based admin access.
 *
 * - roles: + description, + permissions (JSON list of `module:action` keys), unique name.
 * - user: + isSuperAdmin (explicit full access), + adminRoleId (FK roles.id, RESTRICT so a role
 *   still assigned to someone cannot be deleted).
 * - Every existing active admin becomes a super admin, so deploying this changes nobody's
 *   access; restricted roles are assigned afterwards from the admin panel.
 *
 * Supersedes the never-applied AddPermissionsToUser migration (per-admin `permissions` column
 * where NULL meant unrestricted). If that column exists anywhere it is dropped, after checking
 * it holds no restricted grants that would be lost.
 */
export class AdminRoleBasedAccess1795447400000 implements MigrationInterface {
    name = 'AdminRoleBasedAccess1795447400000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        // roles
        if (!(await this.columnExists(queryRunner, 'roles', 'description'))) {
            await queryRunner.query(`ALTER TABLE \`roles\` ADD \`description\` VARCHAR(255) NULL`);
        }
        if (!(await this.columnExists(queryRunner, 'roles', 'permissions'))) {
            await queryRunner.query(`ALTER TABLE \`roles\` ADD \`permissions\` JSON NULL`);
        }
        const duplicateNames: Array<{ name: string }> = await queryRunner.query(
            `SELECT \`name\` FROM \`roles\` GROUP BY \`name\` HAVING COUNT(*) > 1`
        );
        if (duplicateNames.length) {
            throw new Error(`roles.name has duplicates; rename them first: ${duplicateNames.map((d) => d.name).join(', ')}`);
        }
        if (!(await this.indexExists(queryRunner, 'roles', 'UQ_roles_name'))) {
            await queryRunner.query(`CREATE UNIQUE INDEX \`UQ_roles_name\` ON \`roles\` (\`name\`)`);
        }

        // user
        if (await this.columnExists(queryRunner, 'user', 'permissions')) {
            const restricted: unknown[] = await queryRunner.query(
                `SELECT \`id\` FROM \`user\` WHERE \`permissions\` IS NOT NULL LIMIT 1`
            );
            if (restricted.length) {
                throw new Error('user.permissions holds per-admin grants; convert them to roles before migrating.');
            }
            await queryRunner.query(`ALTER TABLE \`user\` DROP COLUMN \`permissions\``);
        }
        if (!(await this.columnExists(queryRunner, 'user', 'isSuperAdmin'))) {
            await queryRunner.query(`ALTER TABLE \`user\` ADD \`isSuperAdmin\` TINYINT(1) NOT NULL DEFAULT 0`);
            await queryRunner.query(
                `UPDATE \`user\` SET \`isSuperAdmin\` = 1 WHERE \`role\` = 'admin' AND \`isDeleted\` = 0`
            );
        }
        if (!(await this.columnExists(queryRunner, 'user', 'adminRoleId'))) {
            await queryRunner.query(`ALTER TABLE \`user\` ADD \`adminRoleId\` VARCHAR(36) NULL`);
        }
        if (!(await this.indexExists(queryRunner, 'user', 'IDX_user_adminRoleId'))) {
            await queryRunner.query(`CREATE INDEX \`IDX_user_adminRoleId\` ON \`user\` (\`adminRoleId\`)`);
        }
        if (!(await this.foreignKeyExists(queryRunner, 'user', 'FK_user_adminRoleId'))) {
            await queryRunner.query(
                `ALTER TABLE \`user\` ADD CONSTRAINT \`FK_user_adminRoleId\` FOREIGN KEY (\`adminRoleId\`) REFERENCES \`roles\` (\`id\`) ON DELETE RESTRICT ON UPDATE CASCADE`
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await this.foreignKeyExists(queryRunner, 'user', 'FK_user_adminRoleId')) {
            await queryRunner.query(`ALTER TABLE \`user\` DROP FOREIGN KEY \`FK_user_adminRoleId\``);
        }
        if (await this.indexExists(queryRunner, 'user', 'IDX_user_adminRoleId')) {
            await queryRunner.query(`DROP INDEX \`IDX_user_adminRoleId\` ON \`user\``);
        }
        if (await this.columnExists(queryRunner, 'user', 'adminRoleId')) {
            await queryRunner.query(`ALTER TABLE \`user\` DROP COLUMN \`adminRoleId\``);
        }
        if (await this.columnExists(queryRunner, 'user', 'isSuperAdmin')) {
            await queryRunner.query(`ALTER TABLE \`user\` DROP COLUMN \`isSuperAdmin\``);
        }
        if (await this.indexExists(queryRunner, 'roles', 'UQ_roles_name')) {
            await queryRunner.query(`DROP INDEX \`UQ_roles_name\` ON \`roles\``);
        }
        if (await this.columnExists(queryRunner, 'roles', 'permissions')) {
            await queryRunner.query(`ALTER TABLE \`roles\` DROP COLUMN \`permissions\``);
        }
        if (await this.columnExists(queryRunner, 'roles', 'description')) {
            await queryRunner.query(`ALTER TABLE \`roles\` DROP COLUMN \`description\``);
        }
    }

    private async columnExists(queryRunner: QueryRunner, table: string, column: string): Promise<boolean> {
        const rows: unknown[] = await queryRunner.query(
            `SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
            [table, column]
        );
        return rows.length > 0;
    }

    private async indexExists(queryRunner: QueryRunner, table: string, index: string): Promise<boolean> {
        const rows: unknown[] = await queryRunner.query(
            `SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
            [table, index]
        );
        return rows.length > 0;
    }

    private async foreignKeyExists(queryRunner: QueryRunner, table: string, name: string): Promise<boolean> {
        const rows: unknown[] = await queryRunner.query(
            `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? AND CONSTRAINT_TYPE = 'FOREIGN KEY' LIMIT 1`,
            [table, name]
        );
        return rows.length > 0;
    }
}
