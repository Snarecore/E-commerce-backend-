import { MigrationInterface, QueryRunner } from 'typeorm';

// Frozen migration mapping. The numbered tables were assigned differently across stores.
const named: Record<string, string> = {
    'privacy-policy-cms': 'privacy-policy',
    return_policy_cms: 'refund-return-policy',
    terms_and_conditions_cms: 'terms-conditions',
};
const numbered = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');
const titles = new Map<string, string>([
    ['privacy policy', 'privacy-policy'],
    ['return refund', 'refund-return-policy'],
    ['refund return', 'refund-return-policy'],
    ['exchange return', 'refund-return-policy'],
    ['return exchange', 'refund-return-policy'],
    ['refund', 'refund-return-policy'],
    ['return', 'refund-return-policy'],
    ['terms conditions', 'terms-conditions'],
    ['terms of service', 'terms-conditions'],
    ['about us', 'about-us'],
    ['shipping delivery', 'shipping-delivery-policy'],
    ['shipping', 'shipping-delivery-policy'],
    ['services', 'services'],
    ['vendor agreement', 'vendor-agreement'],
    ['cookie', 'cookie-policy'],
    ['accessibility', 'accessibility'],
    ['community guidelines', 'community-guideline'],
    ['community guideline', 'community-guideline'],
    ['community ip', 'community-ip-policy'],
]);

interface Source {
    title: string;
    description: string;
    updatedAt: Date | null;
}

export class NamedPolicyPages1795448200000 implements MigrationInterface {
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`CREATE TABLE IF NOT EXISTS policy_pages (
            slug varchar(64) PRIMARY KEY,
            title varchar(255) NOT NULL,
            description longtext NOT NULL,
            createdAt timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            updatedAt timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

        const sources = [
            ...Object.keys(named),
            ...Object.keys(named).map(name => '_legacy_' + name),
            ...numbered.map(n => 'policy-' + n + '-cms'),
        ];
        const candidates = new Map<string, Source>();
        for (const table of sources) {
            if (!(await runner.hasTable(table))) continue;
            const rows: Source[] = await runner.query(
                'SELECT title, description, updatedAt FROM `' + table + '` WHERE isDeleted = 0 ORDER BY updatedAt DESC'
            );
            for (const row of rows) {
                if (!row.title?.trim() || !row.description?.trim() || /^policy\s*\d+$/i.test(row.title.trim())) continue;
                const key = row.title.toLowerCase().replace(/&amp;|&|\band\b|[/-]/g, ' ').replace(/\s+/g, ' ').trim();
                const slug = titles.get(key) ?? titles.get(key.replace(/ policy$/, '')) ?? named[table.replace(/^_legacy_/, '')];
                if (!slug || row.title.length > 255) {
                    console.warn('Unmapped policy preserved in ' + table + ' for manual review.');
                    continue;
                }
                const previous = candidates.get(slug);
                if (!previous || Number(row.updatedAt) > Number(previous.updatedAt)) candidates.set(slug, row);
            }
        }
        for (const [slug, row] of candidates) {
            // Never overwrite an editor's changes on retry or after rollback.
            await runner.query(
                'INSERT INTO policy_pages (slug, title, description) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE slug = slug',
                [slug, row.title, row.description]
            );
        }
    }

    async down(): Promise<void> {
        // Both schemas remain readable. Removing policy_pages would discard post-cutover edits.
    }
}
