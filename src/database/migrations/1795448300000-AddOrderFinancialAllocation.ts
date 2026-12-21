import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOrderFinancialAllocation1795448300000 implements MigrationInterface {
    name = 'AddOrderFinancialAllocation1795448300000';

    private async hasColumn(runner: QueryRunner, table: string, column: string): Promise<boolean> {
        const rows: Array<{ count: number | string }> = await runner.query(
            `SELECT COUNT(*) AS count
             FROM INFORMATION_SCHEMA.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
            [table, column]
        );
        return Number(rows[0]?.count ?? 0) > 0;
    }

    async up(runner: QueryRunner): Promise<void> {
        if (!(await this.hasColumn(runner, 'orders', 'merchandiseDiscountAmount'))) {
            await runner.query(
                `ALTER TABLE \`orders\` ADD COLUMN \`merchandiseDiscountAmount\` DECIMAL(12,2) NULL`
            );
        }
        if (!(await this.hasColumn(runner, 'orders', 'shippingDiscountAmount'))) {
            await runner.query(
                `ALTER TABLE \`orders\` ADD COLUMN \`shippingDiscountAmount\` DECIMAL(12,2) NULL`
            );
        }
        if (!(await this.hasColumn(runner, 'order-summary', 'allocatedCouponDiscount'))) {
            await runner.query(
                `ALTER TABLE \`order-summary\` ADD COLUMN \`allocatedCouponDiscount\` DECIMAL(12,2) NULL`
            );
        }
        if (!(await this.hasColumn(runner, 'order-summary', 'netLineAmount'))) {
            await runner.query(
                `ALTER TABLE \`order-summary\` ADD COLUMN \`netLineAmount\` DECIMAL(12,2) NULL`
            );
        }
    }

    async down(runner: QueryRunner): Promise<void> {
        if (await this.hasColumn(runner, 'order-summary', 'netLineAmount')) {
            await runner.query(`ALTER TABLE \`order-summary\` DROP COLUMN \`netLineAmount\``);
        }
        if (await this.hasColumn(runner, 'order-summary', 'allocatedCouponDiscount')) {
            await runner.query(`ALTER TABLE \`order-summary\` DROP COLUMN \`allocatedCouponDiscount\``);
        }
        if (await this.hasColumn(runner, 'orders', 'shippingDiscountAmount')) {
            await runner.query(`ALTER TABLE \`orders\` DROP COLUMN \`shippingDiscountAmount\``);
        }
        if (await this.hasColumn(runner, 'orders', 'merchandiseDiscountAmount')) {
            await runner.query(`ALTER TABLE \`orders\` DROP COLUMN \`merchandiseDiscountAmount\``);
        }
    }
}
