import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * The single rule for "can this product be bought, in these sizes". Checkout preview and order
 * create both use it, so a cart can never be priced for something the order step would refuse
 * (or the other way round).
 *
 * A product is on sale only when the storefront would list it: not deleted, active (`status`)
 * and approved (`isApprove`). A product with per-size stock must be bought in one of its sizes:
 * a line without a size would take stock off the total while no size is ever reduced, leaving
 * the per-size stock wrong and the warehouse with no size to pack.
 */
export type PurchaseBlockCode = 'PRODUCT_UNAVAILABLE' | 'SIZE_REQUIRED' | 'SIZE_UNAVAILABLE';

export interface PurchaseBlock {
    code: PurchaseBlockCode;
    message: string;
}

export interface PurchasableProduct {
    id: string;
    name?: string | null;
    isDeleted?: boolean | null;
    status?: boolean | null;
    isApprove?: boolean | null;
    sizeStock?: Record<string, number> | null;
}

export interface RequestedLine {
    /** Empty or missing means the line names no size. */
    size?: string | null;
}

export const isOnSale = (product: PurchasableProduct | null | undefined): boolean =>
    Boolean(product && !product.isDeleted && product.status === true && product.isApprove === true);

const sizesOf = (product: PurchasableProduct): string[] =>
    product.sizeStock && typeof product.sizeStock === 'object' && !Array.isArray(product.sizeStock)
        ? Object.keys(product.sizeStock)
        : [];

/** Why these lines of this product cannot be bought, or null when they can. */
export function purchaseBlock(product: PurchasableProduct | null | undefined, lines: RequestedLine[]): PurchaseBlock | null {
    const label = product?.name ? `"${product.name}"` : 'This product';
    if (!product || !isOnSale(product)) {
        return { code: 'PRODUCT_UNAVAILABLE', message: `${label} is no longer available.` };
    }
    const sizes = sizesOf(product);
    if (sizes.length === 0) return null;

    for (const line of lines) {
        const size = String(line.size ?? '').trim();
        if (!size) {
            return { code: 'SIZE_REQUIRED', message: `Please choose a size for ${label} (${sizes.join(', ')}).` };
        }
        if (!sizes.includes(size)) {
            return { code: 'SIZE_UNAVAILABLE', message: `Size "${size}" is not available for ${label}.` };
        }
    }
    return null;
}

/** Throws a 400 with a machine-readable `code` when the lines cannot be bought. */
export function assertPurchasable(product: PurchasableProduct | null | undefined, lines: RequestedLine[]): void {
    const block = purchaseBlock(product, lines);
    if (block) {
        throw new HttpException(
            { statusCode: HttpStatus.BAD_REQUEST, message: block.message, code: block.code, productId: product?.id ?? null },
            HttpStatus.BAD_REQUEST
        );
    }
}
