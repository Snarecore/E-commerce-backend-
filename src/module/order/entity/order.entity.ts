import { AbstractEntity } from '../../../database/abstract.entity';
import { Column, Entity, Index, JoinColumn, ManyToOne, OneToMany } from 'typeorm';
import { OrderStatus, PaymentStatus } from '../../../enums/order-status.enum';
import { OrderConfirmationSource, OrderConfirmationStatus } from '../enums/order-confirmation.enum';
import { OrderSummary } from '../../order-summary/entity/order-summary.entity';
import { User } from '../../user/entities/user.entity';
import { Payments } from '../../payments/entities/payment.entity';

@Entity('orders')
@Index('UQ_orders_orderId', ['orderId'], { unique: true })
@Index('IDX_orders_user_created', ['userId', 'createdAt'])
@Index('IDX_orders_status_created', ['status', 'createdAt'])
@Index('IDX_orders_payment_status', ['paymentStatus', 'createdAt'])
// The expiry worker scans pending confirmations by deadline
@Index('IDX_orders_confirmation_deadline', ['confirmationStatus', 'confirmationDeadline'])
// One gateway payment can settle at most one order
@Index('UQ_orders_paymentIntentId', ['paymentIntentId'], { unique: true })
// A retried checkout with the same idempotency key must not create a second order. Unique on the
// key alone: guest orders have userId NULL, and NULLs never collide in a composite unique index.
@Index('UQ_orders_idempotencyKey', ['idempotencyKey'], { unique: true })
export class Orders extends AbstractEntity {
    @Column({ type: 'varchar', nullable: false })
    orderId: string;

    @Column({ type: 'varchar', nullable: true })
    userId: string;

    @Column({ type: 'varchar', nullable: true })
    paymentIntentId: string;

    @Column({ type: 'varchar', nullable: true })
    stripeSessionId: string;

    @Column({ type: 'decimal', precision: 10, scale: 2, nullable: false })
    totalAmount: number;

    @Column({ type: 'varchar', nullable: false })
    currency: string;

    @Column({ type: 'varchar', nullable: true, default: 'COD' })
    paymentMethod: string;

    @Column({ type: 'json', nullable: true })
    shippingAddress: any;

    @Column({ type: 'text', nullable: true })
    specialNote: string;

    @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
    subtotal: number;

    @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
    deliveryCharge: number;

    @Column({ type: 'varchar', nullable: true })
    courierName: string;

    @Column({ type: 'varchar', nullable: true })
    trackingId: string;

    @Column({ type: 'varchar', nullable: true })
    courierTrackingLink: string;

    @Column({ type: 'varchar', nullable: true })
    idempotencyKey: string;

    @Column({ type: 'varchar', nullable: true })
    rejectionReason: string;

    @Column({ type: 'varchar', nullable: true })
    rejectionMessage: string;

    @Column({ type: 'varchar', nullable: true })
    couponId: string;

    @Column({ type: 'varchar', nullable: true })
    couponCode: string;

    @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
    discountAmount: number;

    @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
    merchandiseDiscountAmount: number | null;

    @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
    shippingDiscountAmount: number | null;

    @Column({ type: 'boolean', default: false })
    megaDiscountApplied: boolean;

    @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true })
    megaDiscountPercentage: number | null;

    @Column({ type: 'json', nullable: true })
    statusHistory: Array<{
        status: string;
        timestamp: string;
        updatedBy: string;
        updatedByUserId?: string;
        note?: string;
    }>;

    @Column({
        type: 'enum',
        enum: OrderStatus,
        default: OrderStatus.PENDING
    })
    status: OrderStatus;
      
    @Column({
        type: 'enum',
        enum: PaymentStatus,
        default: PaymentStatus.PENDING
    })
    paymentStatus: PaymentStatus;

    @Column({ type: 'varchar', length: 64, nullable: true })
    customerIntentFingerprint: string | null;

    @Column({ type: 'json', nullable: true })
    authoritativeSnapshot: Record<string, any> | null;

    @Column({ type: 'boolean', default: false })
    isExchanged: boolean;

    @Column({ type: 'int', default: 0 })
    exchangeCount: number;

    @Column({ type: 'timestamp', nullable: true })
    exchangedAt: Date | null;

    @Column({ type: 'timestamp', nullable: true })
    orderPaymentExpiresAt: Date | null;

    /**
     * Hidden from the default admin order list. Only finished orders (cancelled, rejected,
     * failed, delivered, completed, returned) can be archived; it never touches stock or money.
     * Orders are financial records and are never deleted.
     */
    @Column({ type: 'timestamp', nullable: true })
    archivedAt: Date | null;

    /** Customer confirmation (see OrderConfirmationStatus). Separate from status and paymentStatus. */
    @Column({ type: 'varchar', length: 16, nullable: true })
    confirmationStatus: OrderConfirmationStatus | null;

    /** When an unconfirmed order expires and releases its stock (UTC). */
    @Column({ type: 'timestamp', nullable: true })
    confirmationDeadline: Date | null;

    @Column({ type: 'timestamp', nullable: true })
    confirmedAt: Date | null;

    @Column({ type: 'varchar', length: 16, nullable: true })
    confirmedBy: OrderConfirmationSource | null;

    @Column({ type: 'timestamp', nullable: true })
    expiredAt: Date | null;

    /** Confirmation reminders already sent (0, 1 = 24h before, 2 = 2h before the deadline). */
    @Column({ type: 'tinyint', default: 0 })
    confirmationRemindersSent: number;

    @Column({ type: 'boolean', default: false })
    isPhoneVerified: boolean;

    @Column({ type: 'varchar', length: 20, nullable: true })
    verifiedPhone: string;

    @Column({ type: 'timestamp', nullable: true })
    phoneVerifiedAt: Date;

    @Column({ type: 'varchar', length: 32, nullable: true })
    verificationProvider: string;

    @Column({ type: 'varchar', length: 64, nullable: true })
    verificationChallengeId: string;

    @OneToMany(() => Payments, (payment) => payment.order)
    payments: Payments[];

    @OneToMany(() => OrderSummary, summary => summary.order)
    orderSummaries: OrderSummary[];

    @ManyToOne(() => User, (user) => user.orders, { nullable: true })
    @JoinColumn({ name: 'userId' })
    user: User;
}
