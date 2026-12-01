import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `order-summary`.returnedQuantity: units of each order line already received back and inspected.
 *
 * Lets a courier-returned order (status Returned, nothing inspected yet) be processed, while a line
 * can never be restocked twice. Backfill: orders already processed through the return flow (their
 * status history has a "Return processed" entry) count as fully returned, which keeps today's rule
 * that such an order cannot be processed again.
 */
export class AddOrderSummaryReturnedQuantity1795448000000 implements MigrationInterface {
    name = 'AddOrderSummaryReturnedQuantity1795448000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        const existing: unknown[] = await queryRunner.query(
            `SELECT 1 FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order-summary' AND COLUMN_NAME = 'returnedQuantity' LIMIT 1`
        );
        if (existing.length === 0) {
            await queryRunner.query(`ALTER TABLE \`order-summary\` ADD \`returnedQuantity\` INT NOT NULL DEFAULT 0`);
        }

        await queryRunner.query(
            `UPDATE \`order-summary\` s
             JOIN \`orders\` o ON o.id = s.orderId
             SET s.returnedQuantity = s.quantity
             WHERE o.status = 'Returned'
               AND JSON_SEARCH(o.statusHistory, 'one', 'Return processed%') IS NOT NULL`
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE \`order-summary\` DROP COLUMN \`returnedQuantity\``);
    }
}
