import {
    computePercentageAmount,
    fromPaisa,
    toBasisPoints,
    toPaisaBigInt
} from './pricing-resolver.util';

/**
 * Minimum payable rule for orders (the "floor price").
 *
 * Product discount, mega discount and a coupon stack. Without a floor a large flat coupon on an
 * already discounted cart takes the merchandise total to ৳0. The rule:
 * - a coupon (percentage or fixed) may take at most COUPON_MAX_DISCOUNT_PERCENT of the merchandise
 *   subtotal after product and mega discounts (default 90, so the customer always pays at least 10%);
 * - a free-shipping coupon only ever covers the delivery charge, so it is not capped here;
 * - an order whose merchandise subtotal is ৳0 is refused (see assertPayableSubtotal).
 */
const DEFAULT_MAX_COUPON_PERCENT = 90;

export function maxCouponDiscountPercent(): number {
    const parsed = Number(process.env.COUPON_MAX_DISCOUNT_PERCENT);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return DEFAULT_MAX_COUPON_PERCENT;
    return parsed;
}

/** The coupon discount after the floor: never more than the allowed share of the subtotal. */
export function capCouponDiscount(merchandiseSubtotal: number, discount: number): number {
    const subtotalPaisa = toPaisaBigInt(merchandiseSubtotal);
    const discountPaisa = toPaisaBigInt(discount);
    const capPaisa = computePercentageAmount(subtotalPaisa, toBasisPoints(maxCouponDiscountPercent()));
    const cappedPaisa = discountPaisa > capPaisa ? capPaisa : discountPaisa;
    return fromPaisa(cappedPaisa);
}
