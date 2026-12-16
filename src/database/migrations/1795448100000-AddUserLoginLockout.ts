import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * user.failedLoginAttempts / user.lockedUntil: per-account brute-force lockout for password login.
 * Additive columns with safe defaults (nobody starts locked).
 */
export class AddUserLoginLockout1795448100000 implements MigrationInterface {
    name = 'AddUserLoginLockout1795448100000';

    private async hasColumn(queryRunner: QueryRunner, column: string): Promise<boolean> {
        const rows: unknown[] = await queryRunner.query(
            `SELECT 1 FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = ? LIMIT 1`,
            [column]
        );
        return rows.length > 0;
    }

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (!(await this.hasColumn(queryRunner, 'failedLoginAttempts'))) {
            await queryRunner.query(`ALTER TABLE \`user\` ADD \`failedLoginAttempts\` INT NOT NULL DEFAULT 0`);
        }
        if (!(await this.hasColumn(queryRunner, 'lockedUntil'))) {
            await queryRunner.query(`ALTER TABLE \`user\` ADD \`lockedUntil\` TIMESTAMP NULL`);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE \`user\` DROP COLUMN \`lockedUntil\``);
        await queryRunner.query(`ALTER TABLE \`user\` DROP COLUMN \`failedLoginAttempts\``);
    }
}
