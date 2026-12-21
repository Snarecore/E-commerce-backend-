import { QueryRunner } from 'typeorm';
import { NamedPolicyPages1795448200000 } from './migrations/1795448200000-NamedPolicyPages';

function fixture(tables: Record<string, { title: string; description: string; updatedAt?: Date }[]>) {
    const writes: string[][] = [];
    const runner = {
        hasTable: async (name: string) => Object.prototype.hasOwnProperty.call(tables, name),
        query: async (sql: string, params: string[]) => {
            if (sql.startsWith('SELECT')) return tables[sql.split('`')[1]];
            if (sql.startsWith('CREATE TABLE IF NOT EXISTS policy_pages')) return;
            expect(sql).toMatch(/^INSERT INTO policy_pages .* ON DUPLICATE KEY UPDATE slug = slug$/);
            writes.push(params);
        },
    } as unknown as QueryRunner;
    return { runner, writes };
}

describe('NamedPolicyPages migration', () => {
    const migration = new NamedPolicyPages1795448200000();

    it('recovers the archived named tables without publishing sample slot text', async () => {
        const { runner, writes } = fixture({
            '_legacy_privacy-policy-cms': [{ title: 'Privacy Policy', description: 'Privacy' }],
            _legacy_return_policy_cms: [{ title: 'Exchange & Return', description: 'Returns' }],
            _legacy_terms_and_conditions_cms: [{ title: 'Terms & Conditions', description: 'Terms' }],
            'policy-one-cms': [{ title: 'Policy 1', description: 'Placeholder' }],
        });
        await migration.up(runner);
        expect(writes).toEqual([
            ['privacy-policy', 'Privacy Policy', 'Privacy'],
            ['refund-return-policy', 'Exchange & Return', 'Returns'],
            ['terms-conditions', 'Terms & Conditions', 'Terms'],
        ]);
    });

    it('uses titles instead of slot position and prefers the newest matching content', async () => {
        const { runner, writes } = fixture({
            'privacy-policy-cms': [{ title: 'Privacy Policy', description: 'Old', updatedAt: new Date(1) }],
            'policy-four-cms': [{ title: 'Privacy Policy', description: 'New', updatedAt: new Date(2) }],
            'policy-nine-cms': [{ title: 'Cookie Policy', description: 'Cookies' }],
        });
        await migration.up(runner);
        expect(writes).toEqual([
            ['privacy-policy', 'Privacy Policy', 'New'],
            ['cookie-policy', 'Cookie Policy', 'Cookies'],
        ]);
    });

    it('leaves an empty installation unpublished', async () => {
        const { runner, writes } = fixture({});
        await migration.up(runner);
        expect(writes).toEqual([]);
    });
});
