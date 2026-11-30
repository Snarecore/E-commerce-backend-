/**
 * How long an unpaid online order holds its stock. If the payment is not confirmed within this
 * window, the expiry worker cancels the order and puts the stock and coupon use back.
 *
 * Business rule: 48 hours (2880 minutes). Configurable with ONLINE_PAYMENT_HOLD_MINUTES
 * (10 minutes to 7 days). COD orders have no payment window and never expire.
 */
export const DEFAULT_ONLINE_PAYMENT_HOLD_MINUTES = 48 * 60;
const MIN_HOLD_MINUTES = 10;
const MAX_HOLD_MINUTES = 7 * 24 * 60;

export const getOnlinePaymentHoldMinutes = (): number => {
	const configured = Number(process.env.ONLINE_PAYMENT_HOLD_MINUTES);
	if (!Number.isInteger(configured)) return DEFAULT_ONLINE_PAYMENT_HOLD_MINUTES;
	return Math.min(MAX_HOLD_MINUTES, Math.max(MIN_HOLD_MINUTES, configured));
};

/** The payment deadline for an online order created or revived now. */
export const onlinePaymentDeadline = (from: Date = new Date()): Date =>
	new Date(from.getTime() + getOnlinePaymentHoldMinutes() * 60 * 1000);
