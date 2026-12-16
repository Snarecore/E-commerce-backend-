import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * orders.idempotencyKey becomes unique on its own instead of per (userId, idempotencyKey).
 *
 * Guest orders without a matching account are stored with userId NULL, and MySQL/TiDB treat
 * NULLs as distinct in a unique index, so the old composite index let two concurrent guest
 * submits with the same key create two orders. Keys are client-generated random UUIDs and the
 * service already looks them up globally, so global uniqueness matches the lookup.
 *
 * Aborts with the offending keys if duplicates exist, because those rows need a human decision.
 */
export class GlobalOrderIdempotencyKey1795447300000 implements MigrationInterface {
    name = 'GlobalOrderIdempotencyKey1795447300000';

    private static readonly NEW_INDEX = 'UQ_orders_idempotencyKey';
    private static readonly OLD_INDEX = 'uq_orders_user_idempotency';

    public async up(queryRunner: QueryRunner): Promise<void> {
        const duplicates: Array<{ idempotencyKey: string; n: number }> = await queryRunner.query(`
            SELECT \`idempotencyKey\`, COUNT(*) AS n FROM \`orders\`
            WHERE \`idempotencyKey\` IS NOT NULL
            GROUP BY \`idempotencyKey\` HAVING COUNT(*) > 1
            LIMIT 20
        `);
        if (duplicates.length > 0) {
            const sample = duplicates.map((d) => `${d.idempotencyKey} (x${d.n})`).join(', ');
            throw new Error(`orders.idempotencyKey has duplicates; resolve them before migrating: ${sample}`);
        }

        if (!(await this.indexExists(queryRunner, GlobalOrderIdempotencyKey1795447300000.NEW_INDEX))) {
            await queryRunner.query(
                `CREATE UNIQUE INDEX \`${GlobalOrderIdempotencyKey1795447300000.NEW_INDEX}\` ON \`orders\` (\`idempotencyKey\`)`
            );
        }
        if (await this.indexExists(queryRunner, GlobalOrderIdempotencyKey1795447300000.OLD_INDEX)) {
            await queryRunner.query(`DROP INDEX \`${GlobalOrderIdempotencyKey1795447300000.OLD_INDEX}\` ON \`orders\``);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (!(await this.indexExists(queryRunner, GlobalOrderIdempotencyKey1795447300000.OLD_INDEX))) {
            await queryRunner.query(
                `CREATE UNIQUE INDEX \`${GlobalOrderIdempotencyKey1795447300000.OLD_INDEX}\` ON \`orders\` (\`userId\`, \`idempotencyKey\`)`
            );
        }
        if (await this.indexExists(queryRunner, GlobalOrderIdempotencyKey1795447300000.NEW_INDEX)) {
            await queryRunner.query(`DROP INDEX \`${GlobalOrderIdempotencyKey1795447300000.NEW_INDEX}\` ON \`orders\``);
        }
    }

    private async indexExists(queryRunner: QueryRunner, index: string): Promise<boolean> {
        const rows: unknown[] = await queryRunner.query(
            `SELECT 1 FROM information_schema.STATISTICS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND INDEX_NAME = ? LIMIT 1`,
            [index]
        );
        return rows.length > 0;
    }
}
