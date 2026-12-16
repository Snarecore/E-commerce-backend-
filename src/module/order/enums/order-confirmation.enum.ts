/**
 * Whether the customer has confirmed an order. Separate from the order status (fulfilment) and
 * the payment status (money), so none of the three is overloaded.
 *
 * - PENDING:   placed and holding stock; must be confirmed before the deadline.
 * - CONFIRMED: confirmed by the customer (website/link), by an admin (phone call), or by a
 *              successful online payment. No deadline applies any more.
 * - EXPIRED:   not confirmed in time; the order was cancelled and its stock released.
 *
 * NULL: orders from before this feature, or ones that never needed confirmation.
 */
export enum OrderConfirmationStatus {
    PENDING = 'PENDING',
    CONFIRMED = 'CONFIRMED',
    EXPIRED = 'EXPIRED',
}

export enum OrderConfirmationSource {
    CUSTOMER = 'customer',
    ADMIN = 'admin',
    PAYMENT = 'payment',
}
