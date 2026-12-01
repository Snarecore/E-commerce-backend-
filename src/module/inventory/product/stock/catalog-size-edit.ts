import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Stock rules for a catalogue edit (PUT /product/:id).
 *
 * A product edit never sets stock numbers. The edit form was loaded minutes earlier, so its
 * `quantity`/`sizeStock` are stale: writing them back would silently erase every sale (or stock
 * receipt) made in between, with no ledger entry. Stock changes go through the inventory ledger
 * (stock adjustments, returns, orders) only.
 *
 * What an edit may still do is change WHICH sizes the product offers:
 * - a new size is added with 0 stock (stock it in with an adjustment);
 * - a size can be dropped only while it holds no stock;
 * - an unsized product can get sizes only while its quantity is 0.
 *
 * Pure: the caller passes the CURRENT, row-locked stock and writes back what this returns.
 */
export interface SizeEditPlan {
    /** The new sizeStock to write, or undefined when the size set does not change. */
    sizeStock?: Record<string, number> | null;
    sizesString?: string | null;
    /** True when the request carried stock numbers that differ from the stored ones (ignored). */
    staleStockIgnored: boolean;
}

const normalizeSizeMap = (raw: unknown): Record<string, number> | null => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const size = key.trim();
        if (size) out[size] = Number(value) || 0;
    }
    return Object.keys(out).length > 0 ? out : null;
};

export function planCatalogSizeEdit(
    current: { quantity: number | null | undefined; sizeStock: Record<string, number> | null | undefined },
    requested: { quantity?: unknown; sizeStock?: unknown }
): SizeEditPlan {
    const currentSizes = normalizeSizeMap(current.sizeStock);
    const currentQty = Number(current.quantity) || 0;

    if (requested.sizeStock === undefined) {
        const staleStockIgnored =
            requested.quantity !== undefined && requested.quantity !== null && requested.quantity !== '' &&
            Number(requested.quantity) !== currentQty;
        return { staleStockIgnored };
    }

    const requestedSizes = normalizeSizeMap(requested.sizeStock);
    const requestedKeys = Object.keys(requestedSizes ?? {});
    const currentKeys = Object.keys(currentSizes ?? {});

    const staleStockIgnored = requestedKeys.some((k) => currentSizes && k in currentSizes && requestedSizes![k] !== currentSizes[k]);

    const added = requestedKeys.filter((k) => !currentSizes || !(k in currentSizes));
    const removed = currentKeys.filter((k) => !requestedSizes || !(k in requestedSizes));
    if (added.length === 0 && removed.length === 0) return { staleStockIgnored };

    if (!currentSizes && added.length > 0 && currentQty > 0) {
        throw new HttpException(
            `This product has ${currentQty} in stock without sizes. Adjust its stock to 0 before adding sizes, then stock each size in with a stock adjustment.`,
            HttpStatus.CONFLICT
        );
    }
    const removedWithStock = removed.filter((k) => (currentSizes![k] || 0) > 0);
    if (removedWithStock.length > 0) {
        const detail = removedWithStock.map((k) => `${k} (${currentSizes![k]})`).join(', ');
        throw new HttpException(
            `Cannot remove sizes that still hold stock: ${detail}. Adjust them to 0 first.`,
            HttpStatus.CONFLICT
        );
    }

    const next: Record<string, number> = {};
    for (const key of requestedKeys) next[key] = currentSizes && key in currentSizes ? currentSizes[key] : 0;
    const nextKeys = Object.keys(next);
    return {
        sizeStock: nextKeys.length > 0 ? next : null,
        sizesString: nextKeys.length > 0 ? nextKeys.join(',') : null,
        staleStockIgnored: staleStockIgnored || added.some((k) => (requestedSizes![k] || 0) !== 0),
    };
}
