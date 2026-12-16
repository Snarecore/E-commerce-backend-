import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 48-hour order confirmation.
 *
 * Columns: confirmationStatus, confirmationDeadline, confirmedAt, confirmedBy, expiredAt,
 * confirmationRemindersSent, plus an index for the expiry worker's scan.
 *
 * Backfill (so deploying never expires an order by surprise):
 * - orders already past Pending, or Pending but paid -> CONFIRMED (by 'admin', the legacy flow);
 * - Pending unpaid online orders -> PENDING with their existing payment deadline;
 * - Pending COD orders -> left NULL: their customers were never asked to confirm, so they are
 *   not expired; they keep waiting for admin approval as before. The 48h rule applies to orders
 *   placed from now on;
 * - cancelled / rejected / failed orders -> left NULL (nothing to confirm).
 */
export class AddOrderConfirmation1795447600000 implements MigrationInterface {
    name = 'AddOrderConfirmation1795447600000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        const add = async (column: string, ddl: string) => {
            const exists: unknown[] = await queryRunner.query(
                `SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = ? LIMIT 1`,
                [column]
            );
            if (exists.length === 0) await queryRunner.query(`ALTER TABLE \`orders\` ADD ${ddl}`);
        };
        await add('confirmationStatus', '`confirmationStatus` VARCHAR(16) NULL');
        await add('confirmationDeadline', '`confirmationDeadline` TIMESTAMP NULL');
        await add('confirmedAt', '`confirmedAt` TIMESTAMP NULL');
        await add('confirmedBy', '`confirmedBy` VARCHAR(16) NULL');
        await add('expiredAt', '`expiredAt` TIMESTAMP NULL');
        await add('confirmationRemindersSent', '`confirmationRemindersSent` TINYINT NOT NULL DEFAULT 0');

        const index: unknown[] = await queryRunner.query(
            `SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND INDEX_NAME = 'IDX_orders_confirmation_deadline' LIMIT 1`
        );
        if (index.length === 0) {
            await queryRunner.query(
                `CREATE INDEX \`IDX_orders_confirmation_deadline\` ON \`orders\` (\`confirmationStatus\`, \`confirmationDeadline\`)`
            );
        }

        // Backfill only rows not set yet, so the migration is safe to re-run
        await queryRunner.query(`
            UPDATE \`orders\` SET \`confirmationStatus\` = 'CONFIRMED', \`confirmedAt\` = \`updatedAt\`, \`confirmedBy\` = 'admin'
            WHERE \`confirmationStatus\` IS NULL
              AND (\`status\` NOT IN ('Pending', 'Cancelled', 'Rejected', 'Failed') OR (\`status\` = 'Pending' AND \`paymentStatus\` = 'Paid'))
        `);
        await queryRunner.query(`
            UPDATE \`orders\` SET \`confirmationStatus\` = 'PENDING', \`confirmationDeadline\` = \`orderPaymentExpiresAt\`
            WHERE \`confirmationStatus\` IS NULL AND \`status\` = 'Pending' AND \`orderPaymentExpiresAt\` IS NOT NULL
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX \`IDX_orders_confirmation_deadline\` ON \`orders\``);
        for (const column of ['confirmationRemindersSent', 'expiredAt', 'confirmedBy', 'confirmedAt', 'confirmationDeadline', 'confirmationStatus']) {
            await queryRunner.query(`ALTER TABLE \`orders\` DROP COLUMN \`${column}\``);
        }
    }
}
