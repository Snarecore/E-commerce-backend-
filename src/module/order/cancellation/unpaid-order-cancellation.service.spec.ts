import { DataSource } from 'typeorm';
import { UnpaidOrderCancellationService } from './unpaid-order-cancellation.service';
import { Orders } from '../entity/order.entity';
import { Payments } from '../../payments/entities/payment.entity';
import { OrderSummary } from '../../order-summary/entity/order-summary.entity';
import { Product } from '../../inventory/product/entities/product.entity';
import { OrderStatus, PaymentStatus } from '../../../enums/order-status.enum';
import { PaymentAttemptStatus, PaymentGateway } from '../../payments/enums/payment.enum';

const pendingSsl = { id: 'pay-1', tranId: 'SSLCZ-1', gateway: PaymentGateway.SSLCOMMERZ, status: PaymentAttemptStatus.PENDING } as Payments;

function setup(locked: { order: Partial<Orders>; payments: Partial<Payments>[] }) {
    const queryRunner: any = {
        connect: jest.fn(),
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        rollbackTransaction: jest.fn(),
        release: jest.fn(),
        manager: {
            findOne: jest.fn(async (entity: unknown) => {
                if (entity === Orders) return { id: 'o-1', orderId: 'BB1', statusHistory: [], ...locked.order };
                if (entity === Product) return { id: 'p-1', quantity: 4, sizeStock: null };
                return null;
            }),
            find: jest.fn(async (entity: unknown) => {
                if (entity === Payments) return locked.payments;
                if (entity === OrderSummary) return [{ productId: 'p-1', quantity: 2 }];
                return [];
            }),
            update: jest.fn(),
            save: jest.fn(async (e: unknown) => e),
        },
    };
    const ssl = { queryTransaction: jest.fn().mockResolvedValue({ APIConnect: 'DONE', element: [] }) };
    const service = new UnpaidOrderCancellationService(
        { createQueryRunner: () => queryRunner } as unknown as DataSource,
        ssl as any
    );
    return { service, queryRunner, ssl };
}

const order = (overrides: Partial<Orders> = {}) =>
    ({ id: 'o-1', orderId: 'BB1', status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING, payments: [pendingSsl], ...overrides }) as Orders;

const request = {
    actor: 'customer' as const,
    actorId: 'cust-1',
    allowedStatuses: [OrderStatus.PENDING],
    paymentAttemptStatus: PaymentAttemptStatus.CANCELLED as const,
    ledgerReason: 'CUSTOMER_CANCELLED',
    note: 'Cancelled by customer.',
};

describe('UnpaidOrderCancellationService', () => {
    it('cancels, restocks, releases and closes open attempts as CANCELLED with the actor recorded', async () => {
        const { service, queryRunner } = setup({ order: { status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING }, payments: [pendingSsl] });

        const result = await service.cancel(order(), request);

        expect(result.outcome).toBe('cancelled');
        expect(queryRunner.manager.update).toHaveBeenCalledWith(Product, 'p-1', expect.objectContaining({ quantity: 6 }));
        expect(queryRunner.manager.update).toHaveBeenCalledWith(
            Payments,
            expect.objectContaining({ orderId: 'o-1' }),
            expect.objectContaining({ status: PaymentAttemptStatus.CANCELLED })
        );
        const saved = queryRunner.manager.save.mock.calls.map((c: unknown[]) => c[0]).find((e: any) => e.orderId === 'BB1');
        expect(saved).toMatchObject({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.UNPAID });
        expect(saved.statusHistory.at(-1)).toMatchObject({ updatedBy: 'customer', updatedByUserId: 'cust-1' });
        expect(queryRunner.commitTransaction).toHaveBeenCalled();
    });

    it('postpones without a transaction when the gateway shows the customer paid', async () => {
        const { service, queryRunner, ssl } = setup({ order: {}, payments: [] });
        ssl.queryTransaction.mockResolvedValue({ APIConnect: 'DONE', element: [{ status: 'VALID' }] });

        await expect(service.cancel(order(), request)).resolves.toMatchObject({ outcome: 'postponed' });
        expect(queryRunner.startTransaction).not.toHaveBeenCalled();
    });

    it('re-checks under the lock and changes nothing if a webhook confirmed the payment meanwhile', async () => {
        const { service, queryRunner } = setup({
            order: { status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PAID },
            payments: [{ ...pendingSsl, status: PaymentAttemptStatus.PAID }],
        });

        await expect(service.cancel(order(), request)).resolves.toMatchObject({ outcome: 'skipped' });
        expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
        expect(queryRunner.manager.update).not.toHaveBeenCalled();
        expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
    });

    it('skips orders outside the allowed statuses or holding money, before asking any gateway', async () => {
        const { service, ssl } = setup({ order: {}, payments: [] });
        await expect(service.cancel(order({ status: OrderStatus.SHIPPED }), request)).resolves.toMatchObject({ outcome: 'skipped' });
        await expect(service.cancel(order({ paymentStatus: PaymentStatus.REVIEW_REQUIRED }), request)).resolves.toMatchObject({ outcome: 'skipped' });
        expect(ssl.queryTransaction).not.toHaveBeenCalled();
    });

    describe('confirmation expiry (48h)', () => {
        const expiry = { ...request, actor: 'system' as const, paymentAttemptStatus: PaymentAttemptStatus.EXPIRED as const, confirmationExpiry: true };
        const past = new Date(Date.now() - 1000);

        it('expires an unconfirmed COD order past its deadline and records EXPIRED', async () => {
            const { service, queryRunner } = setup({
                order: { status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING, confirmationStatus: 'PENDING' as any, confirmationDeadline: past },
                payments: [],
            });
            const result = await service.cancel(order({ payments: [], confirmationStatus: 'PENDING' as any, confirmationDeadline: past }), expiry);

            expect(result.outcome).toBe('cancelled');
            const saved = queryRunner.manager.save.mock.calls.map((c: unknown[]) => c[0]).find((e: any) => e.orderId === 'BB1');
            expect(saved).toMatchObject({ status: OrderStatus.CANCELLED, confirmationStatus: 'EXPIRED', expiredAt: expect.any(Date) });
        });

        it('lets a customer who confirmed at the last second win (re-checked under the lock)', async () => {
            const { service, queryRunner } = setup({
                order: { status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING, confirmationStatus: 'CONFIRMED' as any },
                payments: [],
            });
            const result = await service.cancel(order({ payments: [], confirmationStatus: 'PENDING' as any, confirmationDeadline: past }), expiry);

            expect(result).toMatchObject({ outcome: 'skipped', reason: 'The order was confirmed.' });
            expect(queryRunner.manager.update).not.toHaveBeenCalled();
            expect(queryRunner.rollbackTransaction).toHaveBeenCalled();
        });

        it('never expires an order before its deadline', async () => {
            const { service, queryRunner } = setup({ order: {}, payments: [] });
            const future = new Date(Date.now() + 3600_000);
            await expect(
                service.cancel(order({ payments: [], confirmationStatus: 'PENDING' as any, confirmationDeadline: future }), expiry)
            ).resolves.toMatchObject({ outcome: 'skipped' });
            expect(queryRunner.startTransaction).not.toHaveBeenCalled();
        });
    });
});
