import { AuditLogRetentionService, auditLogRetentionDays } from './audit-log-retention.service';

describe('AuditLogRetentionService', () => {
    const env = { ...process.env };
    afterEach(() => {
        process.env = { ...env };
    });

    it('keeps logs for 365 days by default and never less than 30', () => {
        delete process.env.AUDIT_LOG_RETENTION_DAYS;
        expect(auditLogRetentionDays()).toBe(365);
        process.env.AUDIT_LOG_RETENTION_DAYS = '7';
        expect(auditLogRetentionDays()).toBe(365);
        process.env.AUDIT_LOG_RETENTION_DAYS = '90';
        expect(auditLogRetentionDays()).toBe(90);
    });

    it('deletes in batches until a batch comes back short, using the cutoff date', async () => {
        const query = jest
            .fn()
            .mockResolvedValueOnce({ affectedRows: 1000 })
            .mockResolvedValueOnce({ affectedRows: 12 });
        const service = new AuditLogRetentionService({ query } as any);
        const now = new Date('2026-12-01T00:00:00Z');

        await expect(service.purgeExpired(now)).resolves.toBe(1012);
        expect(query).toHaveBeenCalledTimes(2);
        expect(query.mock.calls[0][1][0]).toEqual(new Date('2025-12-01T00:00:00Z'));
    });

    it('never throws out of the cron job', async () => {
        const service = new AuditLogRetentionService({ query: jest.fn().mockRejectedValue(new Error('db down')) } as any);
        await expect(service.purgeExpired()).resolves.toBe(0);
    });
});
