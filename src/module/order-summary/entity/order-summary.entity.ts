import { Column, Entity, Index, ManyToOne, JoinColumn } from 'typeorm';
import { AbstractEntity } from '../../../database/abstract.entity';
import { Orders } from '../../order/entity/order.entity';
import { CostSource } from '../../../enums/profit-report.enum';

@Entity('order-summary')
@Index('IDX_order_summary_vendor_created', ['vendorId', 'createdAt'])
@Index('IDX_order_summary_order', ['orderId'])
@Index('IDX_order_summary_costSource', ['costSource'])
@Index('IDX_order_summary_categories', ['snapshotMainCategoryId', 'snapshotFirstCategoryId'])
export class OrderSummary extends AbstractEntity {
    @Column({ type: 'varchar', nullable: false })
    productId: string;

    @Column({ type: 'varchar', nullable: false })
    productName: string;

    @Column({ type: 'varchar', nullable: true })
    productImage: string;

    @Column({ type: "varchar", nullable: true })
    size: string;

    @Column({ type: "varchar", nullable: true })
    selectedSize: string;

    @Column({ type: 'boolean', default: false })
    isExchanged: boolean;

    @Column({ type: 'int', default: 0 })
    exchangeCount: number;

    @Column({ type: 'varchar', length: 50, nullable: true })
    originalSize: string | null;


    @Column({ type: 'decimal', precision: 10, scale: 2, nullable: false })
    price: number;

    @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
    allocatedCouponDiscount: number | null;

    @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
    netLineAmount: number | null;

    @Column({ type: 'int', nullable: false })
    quantity: number;

    /**
     * Units of this line already received back and inspected (restocked or written off).
     * A return can never exceed `quantity - returnedQuantity`, so a parcel is never restocked twice.
     */
    @Column({ type: 'int', default: 0 })
    returnedQuantity: number;

    @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
    unitCostPrice: number;

    @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
    totalCost: number;

    @Column({ type: 'enum', enum: CostSource, default: CostSource.SNAPSHOT })
    costSource: CostSource;

    @Column({ type: 'uuid', nullable: true })
    snapshotMainCategoryId: string;

    @Column({ type: 'uuid', nullable: true })
    snapshotFirstCategoryId: string;

    @Column({ type: 'uuid', nullable: true })
    snapshotSecondCategoryId: string;

    @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
    commissionAmount: number;

    @Column({ type: 'varchar', nullable: true })
    vendorId: string;

    @Column({ type: 'uuid' })
    orderId: string;

    @ManyToOne(() => Orders, (order) => order.id, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'orderId' })
    order: Orders;
}
