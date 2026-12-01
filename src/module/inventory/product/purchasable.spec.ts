import { HttpException } from '@nestjs/common';
import { assertPurchasable, isOnSale, purchaseBlock } from './purchasable';

describe('purchasable', () => {
    const live = { id: 'p1', name: 'Shirt', isDeleted: false, status: true, isApprove: true, sizeStock: { M: 2, L: 0 } };
    const unsized = { ...live, sizeStock: null };

    it('sells only what the storefront lists', () => {
        expect(isOnSale(live)).toBe(true);
        expect(isOnSale({ ...live, status: false })).toBe(false);
        expect(isOnSale({ ...live, isApprove: false })).toBe(false);
        expect(isOnSale({ ...live, isDeleted: true })).toBe(false);
        expect(isOnSale(null)).toBe(false);
    });

    it('refuses a draft or unapproved product even when its id is known', () => {
        expect(purchaseBlock({ ...live, status: false }, [{ size: 'M' }])?.code).toBe('PRODUCT_UNAVAILABLE');
        expect(purchaseBlock({ ...live, isApprove: false }, [{ size: 'M' }])?.code).toBe('PRODUCT_UNAVAILABLE');
    });

    it('requires a size for a sized product', () => {
        expect(purchaseBlock(live, [{ size: '' }])?.code).toBe('SIZE_REQUIRED');
        expect(purchaseBlock(live, [{}])?.code).toBe('SIZE_REQUIRED');
        expect(purchaseBlock(live, [{ size: 'M' }, { size: null }])?.code).toBe('SIZE_REQUIRED');
    });

    it('refuses a size the product does not offer', () => {
        expect(purchaseBlock(live, [{ size: 'XXL' }])?.code).toBe('SIZE_UNAVAILABLE');
    });

    it('accepts offered sizes (stock is checked separately), and unsized products without a size', () => {
        expect(purchaseBlock(live, [{ size: 'M' }, { size: ' L ' }])).toBeNull();
        expect(purchaseBlock(unsized, [{}])).toBeNull();
    });

    it('throws a 400 carrying a machine-readable code', () => {
        try {
            assertPurchasable(live, [{}]);
            fail('expected throw');
        } catch (e) {
            expect(e).toBeInstanceOf(HttpException);
            expect((e as HttpException).getStatus()).toBe(400);
            expect((e as HttpException).getResponse()).toMatchObject({ code: 'SIZE_REQUIRED', productId: 'p1' });
        }
    });
});
