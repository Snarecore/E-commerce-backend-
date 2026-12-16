import { OrderStatus, PaymentStatus } from '../../../enums/order-status.enum';

/**
 * Payment preconditions for an order to leave the warehouse. Shared by courier booking and by a
 * manual status change to SHIPPED, so the admin status dropdown cannot skip what booking checks.
 *
 * - a payment under review must be resolved first;
 * - an online-payment order must be paid (COD collects on delivery).
 *
 * Returns why the order cannot ship, or null.
 */
export function shipmentPaymentBlock(order: { paymentMethod?: string | null; paymentStatus?: string | null }): string | null {
    if (order.paymentStatus === PaymentStatus.REVIEW_REQUIRED) {
        return 'Payment is under review. Resolve it before shipping.';
    }
    const isCod = (order.paymentMethod || 'COD').toUpperCase() === 'COD';
    if (!isCod && order.paymentStatus !== PaymentStatus.PAID) {
        return 'Online-payment order is not paid yet; it cannot be shipped.';
    }
    return null;
}

/** True for an admin acting through the panel (the courier sync and workers are system actors). */
export function isHumanActor(actor: unknown): boolean {
    if (!actor || typeof actor !== 'object') return false;
    const a = actor as { id?: unknown; role?: unknown };
    return Boolean(a.id) && String(a.role || '').toLowerCase() !== 'system';
}

export const SHIP_TARGET_STATUSES = new Set<string>([OrderStatus.SHIPPED]);
