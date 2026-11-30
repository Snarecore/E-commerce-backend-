import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, In } from 'typeorm';
import Stripe from 'stripe';
import { Orders } from '../entity/order.entity';
import { OrderStatus, PaymentStatus } from '../../../enums/order-status.enum';
import { Payments } from '../../payments/entities/payment.entity';
import { PaymentAttemptStatus, PaymentGateway } from '../../payments/enums/payment.enum';
import { SslcommerzService } from '../../payments/services/sslcommerz.service';
import { PaymentsService } from '../../payments/payments.service';
import { findOrderLines, releaseOrderStock, toReleaseMovements } from '../stock/order-stock';
import { releaseCouponUsage } from '../../coupon/coupon-usage.ledger';
import { InventoryEngineService } from '../../inventory-engine/services/inventory-engine.service';
import { OrderConfirmationStatus } from '../enums/order-confirmation.enum';

export type CancellationActor = 'system' | 'customer' | 'admin';

export interface UnpaidCancellationRequest {
    actor: CancellationActor;
    actorId?: string | null;
    /** Order statuses this caller may cancel from. Each must still hold deducted stock. */
    allowedStatuses: OrderStatus[];
    /** Status open payment attempts end in: EXPIRED for a timeout, CANCELLED otherwise. */
    paymentAttemptStatus: PaymentAttemptStatus.EXPIRED | PaymentAttemptStatus.CANCELLED;
    /** Stock ledger reason code, e.g. EXPIRED_PAYMENT_TIMEOUT or CUSTOMER_CANCELLED. */
    ledgerReason: string;
    /** Status-history note shown to admins and the customer. */
    note: string;
    /**
     * Confirmation expiry: only cancel while the order is still unconfirmed (a customer who
     * confirms at the last second wins, decided under the row lock), and record it as EXPIRED.
     */
    confirmationExpiry?: boolean;
}

export type UnpaidCancellationResult =
    | { outcome: 'cancelled'; order: Orders }
    /** A gateway may hold the customer's money, or could not be asked: nothing was changed. */
    | { outcome: 'postponed'; reason: string }
    /** The order is not an unpaid order in an allowed status (any more): nothing was changed. */
    | { outcome: 'skipped'; reason: string }
    /** The gateway reported a payment that the payments module has now applied: the order is paid. */
    | { outcome: 'recovered_payment' };

const OPEN_ATTEMPTS = [PaymentAttemptStatus.PENDING, PaymentAttemptStatus.UNKNOWN];
const STRIPE_CANCELLABLE = ['requires_payment_method', 'requires_confirmation', 'requires_action', 'requires_capture'];
const MONEY_HELD_STATUSES = new Set<PaymentStatus>([
    PaymentStatus.PAID,
    PaymentStatus.REVIEW_REQUIRED,
    PaymentStatus.PARTIALLY_REFUNDED,
    PaymentStatus.REFUNDED,
]);

/**
 * The one way to cancel an order nobody has paid for: payment-window expiry (system), a
 * customer cancelling their own order, or an admin cancelling an unpaid order.
 *
 * Money first: before touching stock it asks every open gateway attempt whether the customer
 * was charged. A captured or unverifiable charge postpones the cancellation instead of
 * guessing; a Stripe intent that succeeded without its webhook is applied as a payment.
 * Only then, in one transaction under the order's row lock, it returns stock (with ledger
 * entries) and coupon usage, closes the open attempts and records who cancelled and why.
 */
@Injectable()
export class UnpaidOrderCancellationService {
    private readonly logger = new Logger(UnpaidOrderCancellationService.name);
    private stripeClient: Stripe | null = null;

    constructor(
        private readonly dataSource: DataSource,
        private readonly sslcommerzService: SslcommerzService,
        @Optional() private readonly configService?: ConfigService,
        @Optional() private readonly inventoryEngineService?: InventoryEngineService,
        @Optional() private readonly paymentsService?: PaymentsService
    ) {}

    /** `order` must include its `payments` relation. */
    async cancel(order: Orders, request: UnpaidCancellationRequest): Promise<UnpaidCancellationResult> {
        const precheck =
            this.unpaidCancellationBlocker(order, order.payments || [], request.allowedStatuses) ??
            this.confirmationBlocker(order, request);
        if (precheck) return { outcome: 'skipped', reason: precheck };

        // Gateways are asked with no DB lock held
        const gatewayVerdict = await this.verifyNoCapturedPayment(order);
        if (gatewayVerdict) return gatewayVerdict;

        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
            const lockedOrder = await queryRunner.manager.findOne(Orders, {
                where: { id: order.id },
                lock: { mode: 'pessimistic_write' },
            });
            if (!lockedOrder) {
                await queryRunner.rollbackTransaction();
                return { outcome: 'skipped', reason: 'Order not found.' };
            }
            // A webhook may have landed while the gateways were being asked
            const lockedPayments = await queryRunner.manager.find(Payments, { where: { orderId: lockedOrder.id } });
            const blocker =
                this.unpaidCancellationBlocker(lockedOrder, lockedPayments, request.allowedStatuses) ??
                this.confirmationBlocker(lockedOrder, request);
            if (blocker) {
                await queryRunner.rollbackTransaction();
                return { outcome: 'skipped', reason: blocker };
            }

            const summaries = await findOrderLines(queryRunner.manager, lockedOrder);
            const stockChanges = await releaseOrderStock(queryRunner.manager, summaries);
            if (this.inventoryEngineService) {
                const movements = toReleaseMovements(stockChanges, {
                    orderId: lockedOrder.orderId,
                    reason: request.ledgerReason,
                    note: `Order ${lockedOrder.orderId} cancelled (${request.actor}): ${request.note}`,
                });
                for (const movement of movements) {
                    await this.inventoryEngineService.recordMovement(movement, queryRunner.manager);
                }
            }
            await releaseCouponUsage(queryRunner.manager, lockedOrder.orderId);

            await queryRunner.manager.update(
                Payments,
                { orderId: lockedOrder.id, status: In(OPEN_ATTEMPTS) },
                { status: request.paymentAttemptStatus, failureReason: request.note.slice(0, 255) }
            );

            lockedOrder.status = OrderStatus.CANCELLED;
            lockedOrder.paymentStatus = PaymentStatus.UNPAID;
            if (request.confirmationExpiry) {
                lockedOrder.confirmationStatus = OrderConfirmationStatus.EXPIRED;
                lockedOrder.expiredAt = new Date();
            }
            lockedOrder.statusHistory = [
                ...(lockedOrder.statusHistory || []),
                {
                    status: OrderStatus.CANCELLED,
                    timestamp: new Date().toISOString(),
                    updatedBy: request.actor,
                    updatedByUserId: request.actorId || '',
                    note: request.note,
                },
            ];
            const saved = await queryRunner.manager.save(lockedOrder);
            await queryRunner.commitTransaction();

            this.logger.log(`[Order Cancel] ${saved.orderId} cancelled by ${request.actor}; stock and coupon released.`);
            return { outcome: 'cancelled', order: saved };
        } catch (err) {
            await queryRunner.rollbackTransaction();
            throw err;
        } finally {
            await queryRunner.release();
        }
    }

    /** Why this order is not an unpaid order that may be cancelled from its status, or null. */
    unpaidCancellationBlocker(order: Orders, payments: Payments[], allowedStatuses: OrderStatus[]): string | null {
        if (!allowedStatuses.includes(order.status)) {
            return `An order in "${order.status}" status cannot be cancelled this way.`;
        }
        if (MONEY_HELD_STATUSES.has(order.paymentStatus)) {
            return `The order's payment is "${order.paymentStatus}"; it must be refunded or reviewed, not cancelled as unpaid.`;
        }
        if (payments.some((p) => p.status === PaymentAttemptStatus.PAID)) {
            return 'A payment for this order is already confirmed.';
        }
        if (payments.some((p) => p.needsAdminReview || p.status === PaymentAttemptStatus.PROCESSING)) {
            return 'A payment for this order is being processed or reviewed.';
        }
        return null;
    }

    private confirmationBlocker(order: Orders, request: UnpaidCancellationRequest): string | null {
        if (!request.confirmationExpiry) return null;
        if (order.confirmationStatus === OrderConfirmationStatus.CONFIRMED) return 'The order was confirmed.';
        if (order.confirmationStatus === OrderConfirmationStatus.PENDING && order.confirmationDeadline && order.confirmationDeadline.getTime() > Date.now()) {
            return 'The confirmation deadline has not passed.';
        }
        return null;
    }

    /**
     * Asks the gateways whether any open attempt took money. Returns null when it is safe to
     * cancel; otherwise the result to return instead.
     */
    private async verifyNoCapturedPayment(order: Orders): Promise<UnpaidCancellationResult | null> {
        const payments = order.payments || [];

        for (const payment of payments) {
            const isSslcz =
                payment.gateway === PaymentGateway.SSLCOMMERZ || !payment.gateway || payment.tranId?.startsWith('SSLCZ-');
            if (!isSslcz || !OPEN_ATTEMPTS.includes(payment.status)) continue;
            try {
                const queryRes = await this.sslcommerzService.queryTransaction(payment.tranId);
                const element = queryRes?.element?.[0];
                if (element && (element.status === 'VALID' || element.status === 'VALIDATED')) {
                    return { outcome: 'postponed', reason: `Payment ${payment.tranId} is VALID on SSLCommerz.` };
                }
            } catch {
                return { outcome: 'postponed', reason: `SSLCommerz could not confirm payment ${payment.tranId}.` };
            }
        }

        const stripe = this.getStripeClient();
        for (const payment of payments) {
            const isStripe = payment.gateway === PaymentGateway.STRIPE || payment.tranId?.startsWith('pi_');
            const intentId = payment.tranId?.startsWith('pi_') ? payment.tranId : order.paymentIntentId;
            if (!isStripe || !intentId?.startsWith('pi_') || !stripe) continue;
            try {
                const intent = await stripe.paymentIntents.retrieve(intentId);
                if (intent.status === 'succeeded' && this.paymentsService) {
                    // The customer paid but the webhook never arrived: apply it (same rules as the webhook)
                    this.logger.warn(`[Order Cancel] ${order.orderId}: Stripe intent succeeded without a webhook; recovering.`);
                    await this.paymentsService.recoverStripeIntent(intent);
                    return { outcome: 'recovered_payment' };
                }
                if (intent.status === 'succeeded' || intent.status === 'processing') {
                    return { outcome: 'postponed', reason: `Stripe intent is ${intent.status}.` };
                }
                if (STRIPE_CANCELLABLE.includes(intent.status)) {
                    const cancelled = await stripe.paymentIntents.cancel(intentId);
                    if (cancelled.status !== 'canceled') {
                        return { outcome: 'postponed', reason: `Stripe cancel returned "${cancelled.status}".` };
                    }
                }
            } catch (err: any) {
                return { outcome: 'postponed', reason: `Stripe query/cancel failed: ${err?.message}` };
            }
        }
        return null;
    }

    private getStripeClient(): Stripe | null {
        if (!this.stripeClient) {
            const secretKey =
                this.configService?.get<string>('STRIPE_SECRET_KEY') ||
                this.configService?.get<string>('API_SECRET_KEY') ||
                process.env.STRIPE_SECRET_KEY ||
                process.env.API_SECRET_KEY;
            if (secretKey) this.stripeClient = new Stripe(secretKey);
        }
        return this.stripeClient;
    }
}
