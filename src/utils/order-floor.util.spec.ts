import { capCouponDiscount } from './order-floor.util';

describe('capCouponDiscount (floor price)', () => {
    const env = { ...process.env };
    afterEach(() => {
        process.env = { ...env };
    });

    it('keeps a normal discount unchanged', () => {
        expect(capCouponDiscount(1000, 200)).toBe(200);
    });

    it('never lets a coupon take the merchandise total to zero (default: customer pays at least 10%)', () => {
        expect(capCouponDiscount(800, 1000)).toBe(720);
        expect(capCouponDiscount(800, 800)).toBe(720);
    });

    it('uses COUPON_MAX_DISCOUNT_PERCENT and ignores invalid values', () => {
        process.env.COUPON_MAX_DISCOUNT_PERCENT = '50';
        expect(capCouponDiscount(1000, 900)).toBe(500);
        process.env.COUPON_MAX_DISCOUNT_PERCENT = '250';
        expect(capCouponDiscount(1000, 950)).toBe(900);
    });

    it('never returns a negative discount', () => {
        expect(capCouponDiscount(0, 100)).toBe(0);
        expect(capCouponDiscount(500, -20)).toBe(0);
    });
});
