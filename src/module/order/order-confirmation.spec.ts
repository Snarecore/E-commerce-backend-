import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { OrdersService } from './order.service';
import { OrdersRepository } from './order.repository';
import { OrderSummaryRepository } from '../order-summary/order-summary.repository';
import { ProductRepository } from '../inventory/product/product.repository';
import { UniqueCodeGeneratorService } from '../unique-code-generator/unique-code-generator.service';
import { AdminPermissionService } from '../admin-permission/admin-permission.service';
import { OrderStatus, PaymentStatus } from '../../enums/order-status.enum';
import { OrderConfirmationSource, OrderConfirmationStatus } from './enums/order-confirmation.enum';
import { Role } from '../../enums/role.enum';
import { GuestTokenUtil } from './utils/guest-token.util';
import { Orders } from './entity/order.entity';

const HOUR = 3600_000;
const order = (overrides: Partial<Orders> = {}) =>
    ({
        id: 'o-1',
        orderId: 'BB100001',
        userId: 'cust-1',
        status: OrderStatus.PENDING,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: 'COD',
        confirmationStatus: OrderConfirmationStatus.PENDING,
        confirmationDeadline: new Date(Date.now() + 40 * HOUR),
        statusHistory: [],
        ...overrides,
    }) as unknown as Orders;

const OWNER = { id: 'cust-1', role: Role.CUSTOMER };
const ADMIN = { id: 'admin-1', role: Role.ADMIN };

async function setup(row: Orders) {
    const stored = { ...row };
    const manager = {
        findOne: jest.fn(async () => ({ ...stored })),
        save: jest.fn(async (o: Orders) => Object.assign(stored, o)),
    };
    const permissions = { assertPermission: jest.fn().mockResolvedValue(undefined) };
    const module = await Test.createTestingModule({
        providers: [
            OrdersService,
            { provide: DataSource, useValue: { transaction: (cb: (m: unknown) => unknown) => cb(manager) } },
            { provide: UniqueCodeGeneratorService, useValue: {} },
            { provide: OrdersRepository, useValue: { getRepository: () => ({ findOne: jest.fn().mockResolvedValue(row) }) } },
            { provide: OrderSummaryRepository, useValue: {} },
            { provide: ProductRepository, useValue: {} },
            { provide: AdminPermissionService, useValue: permissions },
        ],
    }).compile();
    return { service: module.get(OrdersService), stored, manager, permissions };
}

const status = async (p: Promise<unknown>) => ((await p.catch((e: HttpException) => e)) as HttpException).getStatus();

describe('OrdersService.confirmOrder (48-hour confirmation)', () => {
    it('lets the customer confirm a pending COD order within the window', async () => {
        const { service, stored } = await setup(order());
        const res = await service.confirmOrder('BB100001', OWNER, null);

        expect(res.data?.confirmationStatus).toBe(OrderConfirmationStatus.CONFIRMED);
        expect(stored).toMatchObject({ confirmationStatus: OrderConfirmationStatus.CONFIRMED, confirmedBy: OrderConfirmationSource.CUSTOMER });
        expect(stored.status).toBe(OrderStatus.PENDING); // fulfilment still starts with the admin
        expect(stored.statusHistory.at(-1)).toMatchObject({ note: 'Order confirmed by the customer.' });
    });

    it('lets a guest confirm from the email link token, and hides the order from strangers', async () => {
        const guest = await setup(order({ userId: null } as any));
        await guest.service.confirmOrder('o-1', null, GuestTokenUtil.generate('BB100001', 7));
        expect(guest.stored.confirmationStatus).toBe(OrderConfirmationStatus.CONFIRMED);

        const other = await setup(order());
        expect(await status(other.service.confirmOrder('BB100001', { id: 'cust-2', role: Role.CUSTOMER }, null))).toBe(404);
        expect(other.manager.save).not.toHaveBeenCalled();
    });

    it('lets an admin confirm after a phone call, recorded as admin, with orders:update checked', async () => {
        const { service, stored, permissions } = await setup(order());
        await service.confirmOrder('o-1', ADMIN, null);
        expect(permissions.assertPermission).toHaveBeenCalledWith('admin-1', 'orders:update');
        expect(stored.confirmedBy).toBe(OrderConfirmationSource.ADMIN);

        const denied = await setup(order());
        denied.permissions.assertPermission.mockRejectedValue(new ForbiddenException());
        await expect(denied.service.confirmOrder('o-1', ADMIN, null)).rejects.toThrow(ForbiddenException);
    });

    it('refuses after the 48-hour deadline, after expiry, and for unpaid online orders (409)', async () => {
        expect(await status((await setup(order({ confirmationDeadline: new Date(Date.now() - 1000) }))).service.confirmOrder('o-1', OWNER, null))).toBe(409);
        expect(
            await status(
                (await setup(order({ status: OrderStatus.CANCELLED, confirmationStatus: OrderConfirmationStatus.EXPIRED }))).service.confirmOrder('o-1', OWNER, null)
            )
        ).toBe(409);
        expect(await status((await setup(order({ paymentMethod: 'SSLCOMMERZ' }))).service.confirmOrder('o-1', OWNER, null))).toBe(409);
    });

    it('is idempotent, and a no-op for orders already in fulfilment', async () => {
        const done = await setup(order({ confirmationStatus: OrderConfirmationStatus.CONFIRMED }));
        expect((await done.service.confirmOrder('o-1', OWNER, null)).message).toMatch(/already confirmed/);
        expect(done.manager.save).not.toHaveBeenCalled();

        const shipped = await setup(order({ status: OrderStatus.SHIPPED, confirmationStatus: null } as any));
        await shipped.service.confirmOrder('o-1', OWNER, null);
        expect(shipped.manager.save).not.toHaveBeenCalled();
    });
});
