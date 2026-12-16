/**
 * How long a placed order holds its stock while waiting for confirmation (customer confirm for
 * COD, successful payment for online orders). Unconfirmed orders are expired after it and their
 * stock and coupon use are released.
 *
 * Business rule: exactly 48 elapsed hours (2880 minutes). Configurable with
 * ORDER_CONFIRMATION_WINDOW_MINUTES (10 minutes to 7 days). Timestamps are stored in UTC.
 */
export const DEFAULT_ORDER_CONFIRMATION_WINDOW_MINUTES = 48 * 60;
const MIN_WINDOW_MINUTES = 10;
const MAX_WINDOW_MINUTES = 7 * 24 * 60;

export const getOrderConfirmationWindowMinutes = (): number => {
	const configured = Number(process.env.ORDER_CONFIRMATION_WINDOW_MINUTES);
	if (!Number.isInteger(configured)) return DEFAULT_ORDER_CONFIRMATION_WINDOW_MINUTES;
	return Math.min(MAX_WINDOW_MINUTES, Math.max(MIN_WINDOW_MINUTES, configured));
};

/** The confirmation deadline for an order placed (or revived) now. */
export const orderConfirmationDeadline = (from: Date = new Date()): Date =>
	new Date(from.getTime() + getOrderConfirmationWindowMinutes() * 60 * 1000);
