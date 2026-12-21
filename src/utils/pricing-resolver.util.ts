export interface MegaDiscountState {
	isActive: boolean;
	discountPercentage: number;
}

export interface ProductPricingInput {
	price: number;
	discountType?: string | null;
	discountAmount?: number | null;
}

export interface ProductPricingBreakdown {
	currency: string;
	originalPrice: number;
	productDiscountAmount: number;
	priceAfterProductDiscount: number;
	megaDiscountAmount: number;
	sellingPrice: number;
	totalSavings: number;
	effectiveDiscountPercent: number;
	isMegaDiscountApplied: boolean;
}

export interface ResolvedProductPrice {
	effectivePrice: number;
	discountType: string;
	discountAmount: number;
	isMegaDiscountApplied: boolean;
	pricing: ProductPricingBreakdown;
}

/** Scale factor for percentage basis points: 100.00% = 10000n bps, 1.4% = 140n bps. */
export const BASIS_POINTS_SCALE = 10000n;

/**
 * Convert a decimal monetary value to integer minor units (paisa, 2 decimal places).
 * Uses BigInt-backed half-up parsing to eliminate floating-point precision drift.
 */
export function toPaisaBigInt(amount: number | string): bigint {
	if (typeof amount === 'bigint') return amount;
	const raw = String(amount ?? '').trim();
	if (!raw) return 0n;
	const num = Number(raw);
	if (!Number.isFinite(num) || num <= 0) return 0n;

	// Normalize scientific notation or arbitrary decimals safely to a fixed decimal string.
	const normalized = /e/i.test(raw) ? num.toFixed(6) : raw;
	const [wholePart = '0', fracPart = ''] = normalized.split('.');
	const cleanWhole = wholePart.replace(/\D/g, '') || '0';
	const cleanFrac = fracPart.replace(/\D/g, '').padEnd(3, '0');
	const paisa = BigInt(cleanWhole) * 100n + BigInt(cleanFrac.slice(0, 2));
	const roundDigit = Number(cleanFrac[2] || '0');
	return roundDigit >= 5 ? paisa + 1n : paisa;
}

/**
 * Convert a percentage (0..100, up to 2 decimal places) to integer basis points (0n..10000n).
 * E.g. 1.4% -> 140n, 10.25% -> 1025n, 100% -> 10000n.
 */
export function toBasisPoints(percent: number | string): bigint {
	const num = Number(percent);
	if (!Number.isFinite(num) || num <= 0) return 0n;
	if (num >= 100) return BASIS_POINTS_SCALE;
	const raw = String(percent).trim();
	const normalized = /e/i.test(raw) ? num.toFixed(6) : raw;
	const [wholePart = '0', fracPart = ''] = normalized.split('.');
	const cleanWhole = wholePart.replace(/\D/g, '') || '0';
	const cleanFrac = fracPart.replace(/\D/g, '').padEnd(3, '0');
	const bps = BigInt(cleanWhole) * 100n + BigInt(cleanFrac.slice(0, 2));
	const roundDigit = Number(cleanFrac[2] || '0');
	const rounded = roundDigit >= 5 ? bps + 1n : bps;
	return rounded > BASIS_POINTS_SCALE ? BASIS_POINTS_SCALE : rounded;
}

/**
 * Exact BigInt half-up percentage discount calculation.
 * Avoids JS floating-point error and matches SQL ROUND(amount * (1 - pct / 100), 2).
 */
export function applyPercentageDiscount(amountPaisa: bigint, discountBps: bigint): bigint {
	if (amountPaisa < 0n) {
		throw new Error('Invalid monetary amount');
	}
	if (discountBps < 0n || discountBps > BASIS_POINTS_SCALE) {
		throw new Error('Invalid discount percentage');
	}
	return (amountPaisa * (BASIS_POINTS_SCALE - discountBps) + 5000n) / BASIS_POINTS_SCALE;
}

/**
 * Exact BigInt half-up percentage amount calculation (e.g. coupon discount amount).
 * E.g. 100.05 (10005n) * 30% (3000n) => 3001.5 => 3002n (30.02).
 */
export function computePercentageAmount(amountPaisa: bigint, pctBps: bigint): bigint {
	if (amountPaisa < 0n) {
		throw new Error('Invalid monetary amount');
	}
	if (pctBps < 0n || pctBps > BASIS_POINTS_SCALE) {
		throw new Error('Invalid discount percentage');
	}
	return (amountPaisa * pctBps + 5000n) / BASIS_POINTS_SCALE;
}

/**
 * Convert a signed decimal monetary value (e.g. profit, margin, adjustment) to integer paisa.
 * Preserves negative sign using half-away-from-zero rounding.
 */
export function toSignedPaisaBigInt(amount: number | string): bigint {
	if (typeof amount === 'bigint') return amount;
	const raw = String(amount ?? '').trim();
	if (!raw) return 0n;
	const num = Number(raw);
	if (!Number.isFinite(num) || num === 0) return 0n;
	const sign = num < 0 ? -1n : 1n;
	const absPaisa = toPaisaBigInt(Math.abs(num));
	return sign * absPaisa;
}

/** Round a signed monetary/percentage value (profit, margin, adjustment) to 2 decimals. */
export function roundSignedMoney(amount: number): number {
	return fromPaisa(toSignedPaisaBigInt(amount));
}

/** Convert a decimal monetary value to integer minor units (paisa) as a JS number. */
export function toPaisa(amount: number): number {
	return Number(toPaisaBigInt(amount));
}

/** Convert integer minor units (paisa) back to a 2-decimal number. */
export function fromPaisa(paisa: number | bigint): number {
	return Number(typeof paisa === 'bigint' ? paisa : Math.round(paisa)) / 100;
}

/** Round a monetary number consistently to 2 decimal places (paisa precision). */
export function roundMoney(amount: number): number {
	return fromPaisa(toPaisaBigInt(amount));
}

function getNormalizedMegaPercent(megaDiscount?: MegaDiscountState | null): number {
	if (!megaDiscount?.isActive) return 0;
	const raw = Number(megaDiscount.discountPercentage) || 0;
	if (raw <= 0) return 0;
	return Math.min(Math.max(raw, 0), 100);
}

/**
 * Single source of truth for product pricing breakdown.
 * Rules (preserved from existing business logic):
 * 1. Apply product-level discount (PERCENT/FLAT) to originalPrice.
 * 2. Compound active global mega discount on top of priceAfterProductDiscount.
 * 3. Clamp at 0 and round consistently in integer paisa (2 decimal places).
 */
export function resolveProductPricingBreakdown(
	product: ProductPricingInput,
	megaDiscount?: MegaDiscountState | null,
	currency: string = 'BDT'
): ProductPricingBreakdown {
	const basePaisa = toPaisaBigInt(product?.price ?? 0);
	if (basePaisa <= 0n) {
		return {
			currency,
			originalPrice: 0,
			productDiscountAmount: 0,
			priceAfterProductDiscount: 0,
			megaDiscountAmount: 0,
			sellingPrice: 0,
			totalSavings: 0,
			effectiveDiscountPercent: 0,
			isMegaDiscountApplied: false
		};
	}

	const dType = (product?.discountType || '').trim().toUpperCase();
	const dAmount = Number(product?.discountAmount) || 0;
	let afterProductPaisa = basePaisa;

	if (dAmount > 0) {
		if (dType === 'PERCENT' || dType.includes('PERCENTAGE')) {
			const discountBps = toBasisPoints(dAmount);
			afterProductPaisa = applyPercentageDiscount(basePaisa, discountBps);
		} else if (dType === 'FLAT' || dType.includes('FIXED') || dType.includes('AMOUNT')) {
			const flatPaisa = toPaisaBigInt(dAmount);
			afterProductPaisa = basePaisa > flatPaisa ? basePaisa - flatPaisa : 0n;
		}
	}

	const productDiscountPaisa = basePaisa > afterProductPaisa ? basePaisa - afterProductPaisa : 0n;
	const megaPercent = getNormalizedMegaPercent(megaDiscount);
	const isMegaActive = megaPercent > 0;
	let finalPaisa = afterProductPaisa;

	if (isMegaActive) {
		const megaBps = toBasisPoints(megaPercent);
		finalPaisa = applyPercentageDiscount(afterProductPaisa, megaBps);
	}

	const megaDiscountPaisa = afterProductPaisa > finalPaisa ? afterProductPaisa - finalPaisa : 0n;
	const totalSavingsPaisa = basePaisa > finalPaisa ? basePaisa - finalPaisa : 0n;
	const effectiveDiscountPercent = totalSavingsPaisa > 0n
		? Number((totalSavingsPaisa * BASIS_POINTS_SCALE + basePaisa / 2n) / basePaisa) / 100
		: 0;

	return {
		currency,
		originalPrice: fromPaisa(basePaisa),
		productDiscountAmount: fromPaisa(productDiscountPaisa),
		priceAfterProductDiscount: fromPaisa(afterProductPaisa),
		megaDiscountAmount: fromPaisa(megaDiscountPaisa),
		sellingPrice: fromPaisa(finalPaisa),
		totalSavings: fromPaisa(totalSavingsPaisa),
		effectiveDiscountPercent,
		isMegaDiscountApplied: isMegaActive
	};
}

export function resolveEffectiveProductPrice(
	product: ProductPricingInput,
	megaDiscount?: MegaDiscountState | null
): ResolvedProductPrice {
	const pricing = resolveProductPricingBreakdown(product, megaDiscount);
	return {
		effectivePrice: pricing.sellingPrice,
		discountType: pricing.totalSavings > 0 ? 'PERCENT' : (product?.discountType || 'NONE'),
		discountAmount: pricing.effectiveDiscountPercent,
		isMegaDiscountApplied: pricing.isMegaDiscountApplied,
		pricing
	};
}

/**
 * Shared SQL expression builder for effective selling price sorting and min/max filtering.
 * Uses the exact same compounding formula as resolveProductPricingBreakdown:
 *   1) Product discount (PERCENT/FLAT)
 *   2) Active global mega discount (parameterized via :megaDiscountPct)
 *   3) Clamped >= 0 and rounded to 2 decimal places.
 */
export function buildEffectivePriceSql(
	alias: string,
	megaDiscount?: MegaDiscountState | null,
	paramName: string = 'megaDiscountPct'
): { sql: string; params: Record<string, number> } {
	const afterProductSql = `GREATEST(0, ROUND(
		CASE
			WHEN UPPER(TRIM(COALESCE(${alias}.discountType, ''))) IN ('PERCENT', 'PERCENTAGE')
				THEN (${alias}.price - (${alias}.price * LEAST(GREATEST(COALESCE(${alias}.discountAmount, 0), 0), 100) / 100))
			WHEN UPPER(TRIM(COALESCE(${alias}.discountType, ''))) IN ('FLAT', 'FIXED', 'AMOUNT')
				THEN (${alias}.price - GREATEST(COALESCE(${alias}.discountAmount, 0), 0))
			ELSE ${alias}.price
		END, 2))`;

	const megaPct = getNormalizedMegaPercent(megaDiscount);
	if (megaPct > 0) {
		return {
			sql: `GREATEST(0, ROUND((${afterProductSql}) * (1 - :${paramName} / 100), 2))`,
			params: { [paramName]: megaPct }
		};
	}

	return {
		sql: afterProductSql,
		params: {}
	};
}

/**
 * Deterministic Largest Remainder Method for order-level discount allocation in integer paisa.
 * Uses exact BigInt multiplication and remainder comparison so large orders never lose precision.
 * Guarantees that the sum of allocated item discounts equals the exact capped order discount.
 */
export function allocateDiscountLargestRemainder(
	lineSubtotalsPaisa: number[],
	totalDiscountPaisa: number
): number[] {
	const count = lineSubtotalsPaisa.length;
	if (count === 0) return [];

	const sanitizedSubtotals = lineSubtotalsPaisa.map((v) => {
		const rounded = Math.round(Number(v) || 0);
		return rounded > 0 ? BigInt(rounded) : 0n;
	});
	const subtotalSum = sanitizedSubtotals.reduce((sum, v) => sum + v, 0n);
	const rawDiscount = Math.round(Number(totalDiscountPaisa) || 0);
	const targetDiscount =
		rawDiscount > 0
			? BigInt(rawDiscount) > subtotalSum
				? subtotalSum
				: BigInt(rawDiscount)
			: 0n;

	if (targetDiscount <= 0n || subtotalSum <= 0n) {
		return new Array(count).fill(0);
	}

	const entries = sanitizedSubtotals.map((linePaisa, index) => {
		const numerator = linePaisa * targetDiscount;
		const floorShare = numerator / subtotalSum;
		const remainder = numerator % subtotalSum;
		const allocated = floorShare > linePaisa ? linePaisa : floorShare;
		return {
			index,
			linePaisa,
			allocated,
			remainder
		};
	});

	let remaining = targetDiscount - entries.reduce((sum, e) => sum + e.allocated, 0n);

	// Distribute leftover paisa deterministically: highest exact remainder first, then lowest index.
	const byRemainder = [...entries].sort((a, b) => {
		if (b.remainder > a.remainder) return 1;
		if (b.remainder < a.remainder) return -1;
		return a.index - b.index;
	});

	for (let i = 0; i < byRemainder.length && remaining > 0n; i++) {
		const entry = byRemainder[i];
		if (entry.allocated < entry.linePaisa) {
			entry.allocated += 1n;
			remaining -= 1n;
		}
	}

	return entries.map((e) => Number(e.allocated));
}
