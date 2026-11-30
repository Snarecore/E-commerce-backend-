import { MigrationInterface, QueryRunner } from 'typeorm';

/** orders.archivedAt: finished orders hidden from the default admin list (replaces deleting orders). */
export class AddOrderArchivedAt1795447500000 implements MigrationInterface {
    name = 'AddOrderArchivedAt1795447500000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        const existing: unknown[] = await queryRunner.query(
            `SELECT 1 FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'archivedAt' LIMIT 1`
        );
        if (existing.length === 0) {
            await queryRunner.query(`ALTER TABLE \`orders\` ADD \`archivedAt\` TIMESTAMP NULL`);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE \`orders\` DROP COLUMN \`archivedAt\``);
    }
}
