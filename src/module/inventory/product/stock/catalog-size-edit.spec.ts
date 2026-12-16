import { HttpException } from '@nestjs/common';
import { planCatalogSizeEdit } from './catalog-size-edit';

describe('planCatalogSizeEdit', () => {
    const stored = { quantity: 7, sizeStock: { M: 3, L: 4 } };

    it('keeps live stock when the edit form sends stale numbers for the same sizes', () => {
        // Form loaded with M:5, L:5; two sales happened since. Nothing is written.
        const plan = planCatalogSizeEdit(stored, { quantity: 10, sizeStock: { M: 5, L: 5 } });
        expect(plan.sizeStock).toBeUndefined();
        expect(plan.staleStockIgnored).toBe(true);
    });

    it('writes nothing and flags nothing when the form matches the stored stock', () => {
        const plan = planCatalogSizeEdit(stored, { quantity: 7, sizeStock: { M: 3, L: 4 } });
        expect(plan).toEqual({ staleStockIgnored: false });
    });

    it('ignores a bare quantity on an edit', () => {
        expect(planCatalogSizeEdit(stored, { quantity: 99 })).toEqual({ staleStockIgnored: true });
        expect(planCatalogSizeEdit(stored, {})).toEqual({ staleStockIgnored: false });
    });

    it('adds a new size at 0 and keeps the live stock of existing sizes', () => {
        const plan = planCatalogSizeEdit(stored, { sizeStock: { M: 5, L: 5, XL: 8 } });
        expect(plan.sizeStock).toEqual({ M: 3, L: 4, XL: 0 });
        expect(plan.sizesString).toBe('M,L,XL');
        expect(plan.staleStockIgnored).toBe(true);
    });

    it('drops a size that holds no stock', () => {
        const plan = planCatalogSizeEdit({ quantity: 3, sizeStock: { M: 3, L: 0 } }, { sizeStock: { M: 3 } });
        expect(plan.sizeStock).toEqual({ M: 3 });
        expect(plan.sizesString).toBe('M');
    });

    it('refuses to drop a size that still holds stock', () => {
        expect(() => planCatalogSizeEdit(stored, { sizeStock: { M: 3 } })).toThrow(/L \(4\)/);
    });

    it('refuses to add sizes to an unsized product that holds stock', () => {
        expect(() => planCatalogSizeEdit({ quantity: 5, sizeStock: null }, { sizeStock: { M: 5 } })).toThrow(HttpException);
    });

    it('lets an unsized product with no stock get sizes, starting at 0', () => {
        const plan = planCatalogSizeEdit({ quantity: 0, sizeStock: null }, { sizeStock: { S: 2, M: 0 } });
        expect(plan.sizeStock).toEqual({ S: 0, M: 0 });
    });
});
