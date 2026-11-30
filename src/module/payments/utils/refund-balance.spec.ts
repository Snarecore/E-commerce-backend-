import { computeRefundBalance } from './refund-balance';
import { PaymentAttemptStatus, RefundStatus } from '../enums/payment.enum';

const paid = (amount: string) => ({ amount, currency: 'BDT', status: PaymentAttemptStatus.PAID });

describe('computeRefundBalance', () => {
    it('subtracts settled and in-flight refunds exactly, with no float drift', () => {
        const b = computeRefundBalance(paid('1000.30'), [
            { amount: '100.10', status: RefundStatus.SUCCEEDED },
            { amount: '200.20', status: RefundStatus.FAILED },
        ]);
        expect(b).toMatchObject({ capturedAmount: '1000.30', refundedAmount: '100.10', inFlightAmount: '0.00', refundableAmount: '900.20', canRefund: true });
    });

    it('reserves an in-flight refund and blocks a second one until it settles', () => {
        const b = computeRefundBalance(paid('1000.00'), [{ amount: '400.00', status: RefundStatus.PENDING, initiatedBy: 'ADMIN' }]);
        expect(b).toMatchObject({ inFlightAmount: '400.00', refundableAmount: '600.00', canRefund: false });
        expect(b.refundBlockedReason).toMatch(/in progress/);
    });

    it('lets an admin adopt a system-queued refund that never reached the gateway', () => {
        const b = computeRefundBalance(paid('1000.00'), [
            { amount: '1000.00', status: RefundStatus.PENDING, initiatedBy: 'SYSTEM', gatewayRefundId: null },
        ]);
        expect(b).toMatchObject({ inFlightAmount: '0.00', refundableAmount: '1000.00', canRefund: true });
    });

    it('reports a fully refunded payment and never goes below zero', () => {
        const b = computeRefundBalance(paid('500.00'), [
            { amount: '300.00', status: RefundStatus.SUCCEEDED },
            { amount: '300.00', status: RefundStatus.SUCCEEDED },
        ]);
        expect(b).toMatchObject({ refundableAmount: '0.00', canRefund: false });
    });

    it('allows nothing for a payment that is not paid', () => {
        const b = computeRefundBalance({ amount: '500.00', currency: 'BDT', status: PaymentAttemptStatus.PROCESSING }, []);
        expect(b).toMatchObject({ capturedAmount: '0.00', refundableAmount: '0.00', canRefund: false });
    });
});
