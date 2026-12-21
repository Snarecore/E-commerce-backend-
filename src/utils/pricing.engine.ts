import {
    resolveEffectiveProductPrice,
    resolveProductPricingBreakdown,
    ProductPricingBreakdown,
    toPaisa,
    fromPaisa
} from './pricing-resolver.util';

export interface PricingItem {
    price: number;
    discountType?: string | null;
    discountAmount?: number | null;
}

export interface MegaDiscountRecord {
    isActive?: boolean | null;
    discountPercentage?: number | string | null;
}

export class ProductPricingResolver {
    private static normalizeMega(megaDiscount?: MegaDiscountRecord | null) {
        return megaDiscount
            ? {
                  isActive: Boolean(megaDiscount.isActive),
                  discountPercentage: Number(megaDiscount.discountPercentage || 0)
              }
            : null;
    }

    /**
     * Resolves the full pricing breakdown for a single product item after
     * applying product-level discount and singleton mega discount.
     */
    static resolveBreakdown(
        item: PricingItem,
        megaDiscount?: MegaDiscountRecord | null,
        currency: string = 'BDT'
    ): ProductPricingBreakdown {
        return resolveProductPricingBreakdown(
            {
                price: Number(item?.price) || 0,
                discountType: item?.discountType || undefined,
                discountAmount: Number(item?.discountAmount) || 0
            },
            this.normalizeMega(megaDiscount),
            currency
        );
    }

    /**
     * Resolves the effective unit price of a single product item after
     * applying product-level discount and singleton mega discount.
     */
    static resolveUnitPrice(item: PricingItem, megaDiscount?: MegaDiscountRecord | null): number {
        const resolved = resolveEffectiveProductPrice(
            {
                price: Number(item?.price) || 0,
                discountType: item?.discountType || undefined,
                discountAmount: Number(item?.discountAmount) || 0
            },
            this.normalizeMega(megaDiscount)
        );

        return resolved.effectivePrice;
    }

    /**
     * Calculates the subtotal for a list of cart/order items using integer paisa arithmetic.
     */
    static calculateCartSubtotal(
        items: Array<{ product: PricingItem; quantity: number }>,
        megaDiscount?: MegaDiscountRecord | null
    ): number {
        const totalPaisa = items.reduce((sum, item) => {
            const unitPaisa = toPaisa(this.resolveUnitPrice(item.product, megaDiscount));
            const qty = Math.max(0, Number(item.quantity) || 1);
            return sum + unitPaisa * qty;
        }, 0);
        return fromPaisa(totalPaisa);
    }
}
