import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { OrdersService } from './order.service';
import { OrdersRepository } from './order.repository';
import { OrderSummaryRepository } from '../order-summary/order-summary.repository';
import { ProductRepository } from '../inventory/product/product.repository';
import { UniqueCodeGeneratorService } from '../unique-code-generator/unique-code-generator.service';
import { UnpaidOrderCancellationService } from './cancellation/unpaid-order-cancellation.service';
import { AdminPermissionService } from '../admin-permission/admin-permission.service';
import { OrderStatus, PaymentStatus } from '../../enums/order-status.enum';
import { PaymentAttemptStatus } from '../payments/enums/payment.enum';
import { Role } from '../../enums/role.enum';
import { GuestTokenUtil } from './utils/guest-token.util';
import { Payments } from '../payments/entities/payment.entity';
import { Orders } from './entity/order.entity';

const baseOrder = (overrides: Partial<Orders> = {}) =>
    ({
        id: 'order-uuid-1',
        orderId: 'BB100001',
        userId: 'cust-1',
        status: OrderStatus.PENDING,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: 'SSLCOMMERZ',
        archivedAt: null,
        payments: [],
        ...overrides,
    }) as unknown as Orders;

const ADMIN = { id: 'admin-1', role: Role.ADMIN };
const OWNER = { id: 'cust-1', role: Role.CUSTOMER };
const STRANGER = { id: 'cust-2', role: Role.CUSTOMER };

async function setup(order: Orders | null) {
    const orderRepo = { findOne: jest.fn().mockResolvedValue(order), update: jest.fn().mockResolvedValue(undefined) };
    const realBlocker = new UnpaidOrderCancellationService({} as DataSource, {} as any);
    const cancellation = {
        unpaidCancellationBlocker: jest.fn((o: Orders, p: Payments[], s: OrderStatus[]) => realBlocker.unpaidCancellationBlocker(o, p, s)),
        cancel: jest.fn(async (o: Orders) => ({ outcome: 'cancelled', order: { ...o, status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.UNPAID } })),
    };
    const permissions = { assertPermission: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
        providers: [
            OrdersService,
            { provide: DataSource, useValue: {} },
            { provide: UniqueCodeGeneratorService, useValue: {} },
            { provide: OrdersRepository, useValue: { getRepository: () => orderRepo } },
            { provide: OrderSummaryRepository, useValue: {} },
            { provide: ProductRepository, useValue: {} },
            { provide: UnpaidOrderCancellationService, useValue: cancellation },
            { provide: AdminPermissionService, useValue: permissions },
        ],
    }).compile();
    const service = module.get(OrdersService);
    const updateStatus = jest.spyOn(service, 'updateOrderStatus').mockResolvedValue({
        data: { ...order, status: OrderStatus.CANCELLED },
    } as any);
    return { service, cancellation, permissions, orderRepo, updateStatus };
}

const statusOf = async (p: Promise<unknown>) => (await p.catch((e: HttpException) => e)) as HttpException;

describe('OrdersService cancel & archive', () => {
    describe('cancelOrder', () => {
        it('lets the owner cancel their pending unpaid order through the safe cancellation', async () => {
            const { service, cancellation } = await setup(baseOrder());
            const res = await service.cancelOrder('BB100001', OWNER, null, 'Changed my mind');

            expect(res.data).toMatchObject({ status: OrderStatus.CANCELLED });
            expect(cancellation.cancel).toHaveBeenCalledWith(
                expect.objectContaining({ id: 'order-uuid-1' }),
                expect.objectContaining({
                    actor: 'customer',
                    allowedStatuses: [OrderStatus.PENDING],
                    paymentAttemptStatus: PaymentAttemptStatus.CANCELLED,
                    note: 'Cancelled by customer: Changed my mind',
                })
            );
        });

        it('lets a guest cancel with the order token, and hides the order from strangers (404)', async () => {
            const { service, cancellation } = await setup(baseOrder({ userId: null } as any));
            const token = GuestTokenUtil.generate('BB100001', 7);
            await service.cancelOrder('order-uuid-1', null, token);
            expect(cancellation.cancel).toHaveBeenCalled();

            const other = await setup(baseOrder());
            expect((await statusOf(other.service.cancelOrder('BB100001', STRANGER, null))).getStatus()).toBe(404);
            expect((await statusOf(other.service.cancelOrder('BB100001', null, 'forged'))).getStatus()).toBe(404);
            expect(other.cancellation.cancel).not.toHaveBeenCalled();
        });

        it('refuses a customer once the order is beyond Pending or holds money (409)', async () => {
            for (const order of [
                baseOrder({ status: OrderStatus.PROCESSING }),
                baseOrder({ paymentStatus: PaymentStatus.PAID }),
                baseOrder({ payments: [{ status: PaymentAttemptStatus.PROCESSING } as Payments] }),
            ]) {
                const { service, cancellation, updateStatus } = await setup(order);
                expect((await statusOf(service.cancelOrder('BB100001', OWNER, null))).getStatus()).toBe(409);
                expect(cancellation.cancel).not.toHaveBeenCalled();
                expect(updateStatus).not.toHaveBeenCalled();
            }
        });

        it('cancels a paid order for an admin through the status transition, which queues the refund', async () => {
            const { service, cancellation, updateStatus } = await setup(
                baseOrder({ status: OrderStatus.ORDER_PLACED, paymentStatus: PaymentStatus.PAID })
            );
            const res = await service.cancelOrder('order-uuid-1', ADMIN, null, 'Out of stock');
            expect(updateStatus).toHaveBeenCalledWith(
                'order-uuid-1',
                expect.objectContaining({ newStatus: OrderStatus.CANCELLED }),
                ADMIN
            );
            expect(cancellation.cancel).not.toHaveBeenCalled();
            expect(res.message).toMatch(/refund/i);
        });

        it('lets an admin cancel an unpaid processing COD order, but checks orders:update', async () => {
            const { service, cancellation, permissions } = await setup(baseOrder({ status: OrderStatus.PROCESSING, paymentMethod: 'COD' }));
            await service.cancelOrder('order-uuid-1', ADMIN, null);
            expect(permissions.assertPermission).toHaveBeenCalledWith('admin-1', 'orders:update');
            expect(cancellation.cancel).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ actor: 'admin', allowedStatuses: [OrderStatus.PENDING, OrderStatus.ORDER_PLACED, OrderStatus.PROCESSING] })
            );

            const denied = await setup(baseOrder());
            denied.permissions.assertPermission.mockRejectedValue(new ForbiddenException());
            await expect(denied.service.cancelOrder('order-uuid-1', ADMIN, null)).rejects.toThrow(ForbiddenException);
            expect(denied.cancellation.cancel).not.toHaveBeenCalled();
        });

        it('is idempotent for an already cancelled order', async () => {
            const { service, cancellation } = await setup(baseOrder({ status: OrderStatus.CANCELLED }));
            const res = await service.cancelOrder('BB100001', OWNER, null);
            expect(res.message).toMatch(/already cancelled/);
            expect(cancellation.cancel).not.toHaveBeenCalled();
        });

        it('reports a payment still being confirmed by the gateway as 409, changing nothing', async () => {
            const { service, cancellation } = await setup(baseOrder());
            cancellation.cancel.mockResolvedValue({ outcome: 'postponed', reason: 'VALID on SSLCommerz' } as any);
            const err = await statusOf(service.cancelOrder('BB100001', OWNER, null));
            expect(err.getStatus()).toBe(409);
            expect(String(err.message)).toMatch(/confirming a payment/);
        });
    });

    describe('archive', () => {
        it('archives finished orders only, and never touches stock', async () => {
            const active = await setup(baseOrder({ status: OrderStatus.PROCESSING }));
            expect((await statusOf(active.service.archiveOrder('order-uuid-1', ADMIN))).getStatus()).toBe(409);
            expect(active.orderRepo.update).not.toHaveBeenCalled();

            const done = await setup(baseOrder({ status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID }));
            const res = await done.service.archiveOrder('order-uuid-1', ADMIN);
            expect(done.orderRepo.update).toHaveBeenCalledWith('order-uuid-1', { archivedAt: expect.any(Date) });
            expect(res.data?.archivedAt).toBeInstanceOf(Date);
        });

        it('restores an archived order, and is idempotent', async () => {
            const archived = await setup(baseOrder({ status: OrderStatus.CANCELLED, archivedAt: new Date() } as any));
            await archived.service.unarchiveOrder('order-uuid-1', ADMIN);
            expect(archived.orderRepo.update).toHaveBeenCalledWith('order-uuid-1', { archivedAt: null });

            const notArchived = await setup(baseOrder({ status: OrderStatus.CANCELLED }));
            await notArchived.service.unarchiveOrder('order-uuid-1', ADMIN);
            expect(notArchived.orderRepo.update).not.toHaveBeenCalled();
        });
    });
});
