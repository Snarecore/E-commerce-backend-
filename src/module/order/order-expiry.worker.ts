import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, IsNull, LessThanOrEqual } from 'typeorm';
import { Orders } from './entity/order.entity';
import { OrderStatus, PaymentStatus } from '../../enums/order-status.enum';
import { PaymentAttemptStatus } from '../payments/enums/payment.enum';
import { UnpaidOrderCancellationService } from './cancellation/unpaid-order-cancellation.service';
import { OrderConfirmationNotifier } from './cancellation/order-confirmation-notifier.service';
import { OrderConfirmationStatus } from './enums/order-confirmation.enum';

/** How long a postponed expiry waits before it is checked again. */
const ORDER_EXPIRY_RECHECK_MS = 15 * 60 * 1000;

@Injectable()
export class OrderExpiryWorker {
    private readonly logger = new Logger(OrderExpiryWorker.name);
    constructor(
        private readonly dataSource: DataSource,
        private readonly cancellation: UnpaidOrderCancellationService,
        @Optional() private readonly notifier?: OrderConfirmationNotifier
    ) {}

    /**
     * Singleton cron execution guarded by MySQL Advisory Lock.
     * Enforces strict single-connection lifecycle for GET_LOCK and RELEASE_LOCK in nested try/finally.
     */
    // Every 5 minutes, so an order is cancelled within minutes of its 48h window (ORDER_CONFIRMATION_WINDOW_MINUTES)
    @Cron(CronExpression.EVERY_5_MINUTES)
    async handleExpiredOrders(): Promise<void> {
        let queryRunner: any = null;
        let lockAcquired = false;

        try {
            queryRunner = this.dataSource.createQueryRunner();
            await queryRunner.connect();

            // Strict single-connection MySQL Advisory Lock (non-blocking, timeout 0)
            const [lockResult] = await queryRunner.query(
                "SELECT GET_LOCK('order_expiry_worker_lock', 0) AS isLocked"
            );

            lockAcquired = Number(lockResult?.isLocked) === 1;

            if (!lockAcquired) {
                this.logger.debug('[Order Expiry Worker] Another worker holds the advisory lock. Skipping run.');
                return;
            }

            this.logger.log('[Order Expiry Worker] Acquired advisory lock. Scanning candidate expired orders...');

            const now = new Date();
            const orderRepo = this.dataSource.getRepository(Orders);
            const expiredCandidates = await orderRepo.find({
                where: {
                    status: OrderStatus.PENDING,
                    paymentStatus: PaymentStatus.PENDING,
                    orderPaymentExpiresAt: LessThanOrEqual(now),
                    isDeleted: false
                },
                relations: ['payments', 'orderSummaries'],
                // Oldest first; postponed orders move their next check forward (see postpone), so a
                // handful of stuck orders can never occupy every slot of every run
                order: { orderPaymentExpiresAt: 'ASC' },
                take: 20
            });

            if (expiredCandidates?.length) {
                this.logger.log(`[Order Expiry Worker] Found ${expiredCandidates.length} candidate expired order(s).`);
                for (const order of expiredCandidates) {
                    await this.processExpiredOrder(order);
                }
            }

            // COD orders have no payment window: they expire when not confirmed within 48h
            const unconfirmedCod = await orderRepo.find({
                where: {
                    status: OrderStatus.PENDING,
                    confirmationStatus: OrderConfirmationStatus.PENDING,
                    confirmationDeadline: LessThanOrEqual(now),
                    orderPaymentExpiresAt: IsNull(),
                    isDeleted: false
                },
                relations: ['payments'],
                order: { confirmationDeadline: 'ASC' },
                take: 20
            });
            for (const order of unconfirmedCod || []) {
                await this.processUnconfirmedOrder(order);
            }

            await this.notifier?.sendDueReminders(now);
        } catch (err: any) {
            this.logger.error(`[Order Expiry Worker Error] ${err?.message}`);
        } finally {
            if (queryRunner) {
                if (lockAcquired) {
                    try {
                        await queryRunner.query("SELECT RELEASE_LOCK('order_expiry_worker_lock')");
                    } catch (releaseErr: any) {
                        this.logger.error(`[Order Expiry Lock Release Error] ${releaseErr?.message}`);
                    }
                }
                await queryRunner.release().catch(() => null);
            }
        }
    }

    /**
     * Leaves the order pending and moves its next expiry check forward, so it drops to the back of
     * the queue instead of blocking every run until someone resolves it.
     */
    private async postpone(order: Orders, reason: string): Promise<void> {
        this.logger.warn(`[Order Expiry] Postponing cancellation of ${order.orderId}: ${reason}`);
        await this.dataSource
            .getRepository(Orders)
            .update(order.id, { orderPaymentExpiresAt: new Date(Date.now() + ORDER_EXPIRY_RECHECK_MS) });
    }

    /**
     * Cancels one expired order through the shared unpaid-order cancellation, which checks the
     * gateways before touching stock. COD orders have no payment window and are never touched.
     */
    async processExpiredOrder(order: Orders): Promise<void> {
        const isCod =
            !order.paymentMethod ||
            order.paymentMethod.toUpperCase() === 'COD' ||
            order.paymentMethod.toUpperCase() === 'CASH_ON_DELIVERY' ||
            order.paymentMethod.toLowerCase().includes('cash');
        if (isCod || !order.orderPaymentExpiresAt) return;

        try {
            const result = await this.cancellation.cancel(order, {
                actor: 'system',
                allowedStatuses: [OrderStatus.PENDING],
                paymentAttemptStatus: PaymentAttemptStatus.EXPIRED,
                ledgerReason: 'EXPIRED_PAYMENT_TIMEOUT',
                note: 'Order payment window expired without successful payment. Stock restored.',
                confirmationExpiry: true,
            });
            if (result.outcome === 'postponed') {
                await this.postpone(order, result.reason);
            } else if (result.outcome === 'skipped') {
                this.logger.log(`[Order Expiry] Order ${order.orderId} not cancelled: ${result.reason}`);
            } else if (result.outcome === 'cancelled') {
                await this.notifier?.notifyExpired(result.order);
            }
        } catch (err: any) {
            this.logger.error(`[Order Expiry Transaction Error] Failed to cancel order ${order.orderId}: ${err?.message}`);
        }
    }

    /** Expires a COD order nobody confirmed within its 48-hour window and releases its stock. */
    async processUnconfirmedOrder(order: Orders): Promise<void> {
        try {
            const result = await this.cancellation.cancel(order, {
                actor: 'system',
                allowedStatuses: [OrderStatus.PENDING],
                paymentAttemptStatus: PaymentAttemptStatus.EXPIRED,
                ledgerReason: 'CONFIRMATION_EXPIRED',
                note: 'Order was not confirmed within 48 hours. Stock released.',
                confirmationExpiry: true,
            });
            if (result.outcome === 'cancelled') {
                this.logger.log(`[Order Expiry] Order ${order.orderId} expired unconfirmed; stock released.`);
                await this.notifier?.notifyExpired(result.order);
            } else if (result.outcome !== 'recovered_payment') {
                this.logger.log(`[Order Expiry] Order ${order.orderId} not expired: ${result.reason}`);
            }
        } catch (err: any) {
            this.logger.error(`[Order Expiry Transaction Error] Failed to expire order ${order.orderId}: ${err?.message}`);
        }
    }
}
