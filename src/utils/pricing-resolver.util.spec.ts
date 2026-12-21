import {
	allocateDiscountLargestRemainder,
	applyPercentageDiscount,
	buildEffectivePriceSql,
	computePercentageAmount,
	resolveEffectiveProductPrice,
	resolveProductPricingBreakdown,
	roundSignedMoney,
	toBasisPoints,
	toPaisaBigInt,
	toSignedPaisaBigInt
} from './pricing-resolver.util';
import { toSafeProduct } from './safe-product.util';

describe('ProductPricingResolver', () => {
	it('should use individual product discount when Mega Discount is OFF', () => {
		const product = {
			price: 1000,
			discountType: 'PERCENT',
			discountAmount: 10
		};
		const megaDiscount = {
			isActive: false,
			discountPercentage: 20
		};

		const result = resolveEffectiveProductPrice(product, megaDiscount);

		expect(result.effectivePrice).toBe(900.00);
		expect(result.discountType).toBe('PERCENT');
		expect(result.discountAmount).toBe(10);
		expect(result.isMegaDiscountApplied).toBe(false);
	});

	it('should apply Mega Discount on top of individual discount when Mega Discount is ON', () => {
		const product = {
			price: 1000,
			discountType: 'PERCENT',
			discountAmount: 10
		};
		const megaDiscount = {
			isActive: true,
			discountPercentage: 20
		};

		const result = resolveEffectiveProductPrice(product, megaDiscount);

		expect(result.effectivePrice).toBe(720.00);
		expect(result.discountType).toBe('PERCENT');
		expect(result.discountAmount).toBe(28);
		expect(result.isMegaDiscountApplied).toBe(true);
	});

	it('should auto-discount product without individual discount when Mega Discount is ON', () => {
		const product = {
			price: 1000,
			discountType: 'NONE',
			discountAmount: 0
		};
		const megaDiscount = {
			isActive: true,
			discountPercentage: 25
		};

		const result = resolveEffectiveProductPrice(product, megaDiscount);

		expect(result.effectivePrice).toBe(750.00);
		expect(result.discountType).toBe('PERCENT');
		expect(result.discountAmount).toBe(25);
		expect(result.isMegaDiscountApplied).toBe(true);
	});

	it('should handle decimal float precision correctly using Number.EPSILON rounding', () => {
		const product = {
			price: 999,
			discountType: 'NONE',
			discountAmount: 0
		};
		const megaDiscount = {
			isActive: true,
			discountPercentage: 17
		};

		const result = resolveEffectiveProductPrice(product, megaDiscount);

		expect(result.effectivePrice).toBe(829.17);
		expect(result.isMegaDiscountApplied).toBe(true);
	});

	it('should return full consistent breakdown without double-rounding for flat discount', () => {
		const breakdown = resolveProductPricingBreakdown(
			{ price: 1999, discountType: 'FLAT', discountAmount: 100 },
			{ isActive: false, discountPercentage: 0 }
		);

		expect(breakdown.originalPrice).toBe(1999);
		expect(breakdown.productDiscountAmount).toBe(100);
		expect(breakdown.priceAfterProductDiscount).toBe(1899);
		expect(breakdown.megaDiscountAmount).toBe(0);
		expect(breakdown.sellingPrice).toBe(1899);
		expect(breakdown.totalSavings).toBe(100);
		expect(breakdown.effectiveDiscountPercent).toBe(5);
		expect(breakdown.currency).toBe('BDT');
	});

	it('should return compounding breakdown for product discount + mega discount', () => {
		const breakdown = resolveProductPricingBreakdown(
			{ price: 2000, discountType: 'PERCENT', discountAmount: 20 },
			{ isActive: true, discountPercentage: 10 }
		);

		expect(breakdown.originalPrice).toBe(2000);
		expect(breakdown.productDiscountAmount).toBe(400);
		expect(breakdown.priceAfterProductDiscount).toBe(1600);
		expect(breakdown.megaDiscountAmount).toBe(160);
		expect(breakdown.sellingPrice).toBe(1440);
		expect(breakdown.totalSavings).toBe(560);
		expect(breakdown.effectiveDiscountPercent).toBe(28);
		expect(breakdown.isMegaDiscountApplied).toBe(true);
	});

	it('should build parameterized compounding SQL when mega discount is active', () => {
		const { sql, params } = buildEffectivePriceSql('product', {
			isActive: true,
			discountPercentage: 15
		});

		expect(sql).toContain('PERCENT');
		expect(sql).toContain('FLAT');
		expect(sql).toContain(':megaDiscountPct');
		expect(sql).not.toContain('15');
		expect(params).toEqual({ megaDiscountPct: 15 });
	});

	it('should never expose internal cost in toSafeProduct and should include pricing', () => {
		const safe = toSafeProduct(
			{
				id: 'p1',
				name: 'Shirt',
				slug: 'shirt',
				sku: 'SKU-1',
				price: 2000,
				cost: 900,
				discountType: 'PERCENT',
				discountAmount: 20,
				status: true,
				isApprove: true
			} as any,
			{ isActive: true, discountPercentage: 10 }
		);

		expect('cost' in safe).toBe(false);
		expect((safe as any).cost).toBeUndefined();
		expect(safe.sellingPrice).toBe(1440);
		expect(safe.pricing.originalPrice).toBe(2000);
		expect(safe.pricing.productDiscountAmount).toBe(400);
		expect(safe.pricing.megaDiscountAmount).toBe(160);
		expect(safe.pricing.sellingPrice).toBe(1440);
	});

	it('should match SQL half-up rounding for fractional discount prices (100.05 at 10% => 90.05)', () => {
		const breakdown = resolveProductPricingBreakdown(
			{ price: 100.05, discountType: 'PERCENT', discountAmount: 10 },
			{ isActive: false, discountPercentage: 0 }
		);

		expect(breakdown.sellingPrice).toBe(90.05);
		expect(breakdown.productDiscountAmount).toBe(10);
		expect(breakdown.originalPrice - breakdown.productDiscountAmount).toBeCloseTo(breakdown.sellingPrice, 2);
	});

	it('should allocate coupon discounts exactly with Largest Remainder Method (no lost paisa)', () => {
		const allocated = allocateDiscountLargestRemainder([100000, 100000, 100000], 10000);
		expect(allocated).toEqual([3334, 3333, 3333]);
		expect(allocated.reduce((sum, v) => sum + v, 0)).toBe(10000);

		const zeroAlloc = allocateDiscountLargestRemainder([50000, 50000], 0);
		expect(zeroAlloc).toEqual([0, 0]);

		const cappedAlloc = allocateDiscountLargestRemainder([3000, 7000], 20000);
		expect(cappedAlloc).toEqual([3000, 7000]);
	});

	it('should perform exact BigInt paisa + basis points percentage calculations', () => {
		expect(toPaisaBigInt('102.50')).toBe(10250n);
		expect(toPaisaBigInt(1500)).toBe(150000n);
		expect(toBasisPoints(1.4)).toBe(140n);
		expect(toBasisPoints(10.25)).toBe(1025n);
		expect(toBasisPoints(100)).toBe(10000n);

		// 100.05 at 10% => 9004.5 -> half-up => 9005 (90.05)
		expect(applyPercentageDiscount(10005n, 1000n)).toBe(9005n);
		// 102.50 at 1.4% => 10106.5 -> half-up => 10107 (101.07)
		expect(applyPercentageDiscount(10250n, 140n)).toBe(10107n);
		// 0% and 100% boundary cases
		expect(applyPercentageDiscount(150000n, 0n)).toBe(150000n);
		expect(applyPercentageDiscount(150000n, 10000n)).toBe(0n);

		expect(() => applyPercentageDiscount(-1n, 100n)).toThrow('Invalid monetary amount');
		expect(() => applyPercentageDiscount(1000n, 10001n)).toThrow('Invalid discount percentage');
	});

	it('should preserve negative values for signed profit and margin calculations', () => {
		expect(toSignedPaisaBigInt(-50)).toBe(-5000n);
		expect(roundSignedMoney(950 - 1000)).toBe(-50);
		expect(roundSignedMoney(((950 - 1000) / 950) * 100)).toBe(-5.26);
		expect(roundSignedMoney(0)).toBe(0);
	});

	it('should compute exact half-up coupon percentage amount (100.05 at 30% => 30.02)', () => {
		expect(computePercentageAmount(10005n, 3000n)).toBe(3002n);
	});
});
