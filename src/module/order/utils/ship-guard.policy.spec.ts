import { isHumanActor, shipmentPaymentBlock } from './ship-guard.policy';

describe('shipmentPaymentBlock', () => {
    it('lets COD orders ship before payment', () => {
        expect(shipmentPaymentBlock({ paymentMethod: 'COD', paymentStatus: 'Pending' })).toBeNull();
    });
    it('blocks an unpaid online order', () => {
        expect(shipmentPaymentBlock({ paymentMethod: 'SSLCOMMERZ', paymentStatus: 'Unpaid' })).toMatch(/not paid/);
    });
    it('lets a paid online order ship', () => {
        expect(shipmentPaymentBlock({ paymentMethod: 'SSLCOMMERZ', paymentStatus: 'Paid' })).toBeNull();
    });
    it('blocks any order whose payment is under review', () => {
        expect(shipmentPaymentBlock({ paymentMethod: 'COD', paymentStatus: 'Review Required' })).toMatch(/under review/);
    });
});

describe('isHumanActor', () => {
    it('treats panel admins as human and sync/workers as system', () => {
        expect(isHumanActor({ id: 'admin-1', role: 'admin' })).toBe(true);
        expect(isHumanActor({ id: null, role: 'system' })).toBe(false);
        expect(isHumanActor('system')).toBe(false);
        expect(isHumanActor(undefined)).toBe(false);
    });
});
