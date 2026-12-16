import { CurrencyUtils } from '../../../utils/currency.utils';
import { PaymentAttemptStatus, RefundStatus } from '../enums/payment.enum';

interface PaymentLike {
    amount: string | number | null;
    currency?: string | null;
    status: PaymentAttemptStatus;
}

interface RefundLike {
    amount: string | number | null;
    status: RefundStatus;
    initiatedBy?: string | null;
    gatewayRefundId?: string | null;
}

/** Refund position of one payment, in exact 2-decimal strings. The admin panel renders this as-is. */
export interface RefundBalance {
    capturedAmount: string;
    /** Settled refunds. */
    refundedAmount: string;
    /** Refunds sent or queued but not settled yet (pending, processing, unknown). */
    inFlightAmount: string;
    /** What a new refund may still take: captured − refunded − in flight, never below 0. */
    refundableAmount: string;
    /** Whether an admin can start a refund right now. */
    canRefund: boolean;
    /** Why not, when canRefund is false. */
    refundBlockedReason: string | null;
}

const IN_FLIGHT = new Set<RefundStatus>([RefundStatus.PENDING, RefundStatus.PROCESSING, RefundStatus.UNKNOWN]);

const toPaisa = (amount: string | number | null | undefined, currency: string): bigint => {
    const n = Number(amount ?? 0);
    if (!Number.isFinite(n) || n <= 0) return 0n;
    // DECIMAL(12,2) values: toFixed(2) is exact for them and gives the strict string the converter wants
    return CurrencyUtils.toMinorUnitsBigInt(n.toFixed(2), currency);
};

/**
 * A system-queued refund that has not reached the gateway yet (late payment, duplicate capture,
 * cancelled paid order) is adopted by the next admin refund instead of blocking it.
 */
export const isAdoptableSystemRefund = (r: RefundLike): boolean =>
    r.initiatedBy === 'SYSTEM' && r.status === RefundStatus.PENDING && !r.gatewayRefundId;

/**
 * Single source of truth for "how much can still be refunded", computed in integer minor
 * units. Used both to enforce refunds and to show the balance in the admin panel, so the two
 * can never disagree.
 */
export function computeRefundBalance(payment: PaymentLike, refunds: RefundLike[] = []): RefundBalance {
    const currency = payment.currency || 'BDT';
    const captured = payment.status === PaymentAttemptStatus.PAID ? toPaisa(payment.amount, currency) : 0n;

    let refunded = 0n;
    let inFlight = 0n;
    let blockingInFlight = false;
    for (const r of refunds) {
        if (r.status === RefundStatus.SUCCEEDED) refunded += toPaisa(r.amount, currency);
        else if (IN_FLIGHT.has(r.status)) {
            // An adoptable system refund will be replaced by the admin's refund, so it does not reserve balance
            if (isAdoptableSystemRefund(r)) continue;
            inFlight += toPaisa(r.amount, currency);
            blockingInFlight = true;
        }
    }

    const remaining = captured - refunded - inFlight;
    const refundable = remaining > 0n ? remaining : 0n;

    let reason: string | null = null;
    if (payment.status !== PaymentAttemptStatus.PAID) reason = 'Only paid payments can be refunded.';
    else if (blockingInFlight) reason = 'Another refund is still in progress. Wait for it to settle.';
    else if (refundable === 0n) reason = 'This payment has been fully refunded.';

    return {
        capturedAmount: CurrencyUtils.fromPaisaToString(captured),
        refundedAmount: CurrencyUtils.fromPaisaToString(refunded),
        inFlightAmount: CurrencyUtils.fromPaisaToString(inFlight),
        refundableAmount: CurrencyUtils.fromPaisaToString(refundable),
        canRefund: reason === null,
        refundBlockedReason: reason,
    };
}
