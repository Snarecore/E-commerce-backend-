import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-admin permission keys (`module:action`). NULL means unrestricted, which is what every
 * existing admin gets, so deploying this changes nobody's access until it is configured.
 */
export class AddPermissionsToUser1787445000000 implements MigrationInterface {
    name = 'AddPermissionsToUser1787445000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        const existing: unknown[] = await queryRunner.query(`
            SELECT COLUMN_NAME FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = 'permissions'
        `);
        if (existing.length === 0) {
            await queryRunner.query(`ALTER TABLE \`user\` ADD \`permissions\` JSON NULL`);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE \`user\` DROP COLUMN \`permissions\``);
    }
}
