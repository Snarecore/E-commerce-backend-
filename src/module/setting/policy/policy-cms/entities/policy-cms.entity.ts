import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { PolicySlug } from '../policy-cms.type';

@Entity('policy_pages')
export class PolicyPage {
    @PrimaryColumn({ type: 'varchar', length: 64 })
    slug: PolicySlug;

    @Column({ type: 'varchar', length: 255 })
    title: string;

    @Column({ type: 'longtext' })
    description: string;

    @CreateDateColumn({ type: 'timestamp', precision: 6 })
    createdAt: Date;

    @UpdateDateColumn({ type: 'timestamp', precision: 6 })
    updatedAt: Date;
}
