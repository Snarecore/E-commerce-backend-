import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';

const DEFAULT_RETENTION_DAYS = 365;
const BATCH_SIZE = 1000;
const MAX_BATCHES_PER_RUN = 200;

/** Days to keep audit logs (AUDIT_LOG_RETENTION_DAYS, default 365, minimum 30). */
export function auditLogRetentionDays(): number {
    const parsed = Number(process.env.AUDIT_LOG_RETENTION_DAYS);
    return Number.isInteger(parsed) && parsed >= 30 ? parsed : DEFAULT_RETENTION_DAYS;
}

/**
 * Deletes audit logs older than the retention period (privacy: personal data is not kept forever).
 *
 * Runs nightly and deletes in small batches so it never holds a long lock on audit_logs. Safe to
 * run on several instances at once: each batch only deletes rows that are still there.
 */
@Injectable()
export class AuditLogRetentionService {
    private readonly logger = new Logger(AuditLogRetentionService.name);

    constructor(private readonly dataSource: DataSource) {}

    @Cron('30 3 * * *', { timeZone: 'Asia/Dhaka' })
    async purgeExpired(now: Date = new Date()): Promise<number> {
        const cutoff = new Date(now.getTime() - auditLogRetentionDays() * 24 * 60 * 60 * 1000);
        let deleted = 0;
        try {
            for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
                const result: any = await this.dataSource.query(
                    'DELETE FROM `audit_logs` WHERE `createdAt` < ? ORDER BY `createdAt` LIMIT ' + BATCH_SIZE,
                    [cutoff]
                );
                const affected = Number(result?.affectedRows ?? result?.[1] ?? 0);
                deleted += affected;
                if (affected < BATCH_SIZE) break;
            }
            if (deleted > 0) this.logger.log(`Deleted ${deleted} audit logs older than ${cutoff.toISOString()}.`);
        } catch (err: any) {
            this.logger.error(`Audit log retention failed: ${err?.message}`);
        }
        return deleted;
    }
}
