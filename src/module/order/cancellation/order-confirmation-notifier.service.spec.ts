import { DataSource } from 'typeorm';
import { OrderConfirmationNotifier } from './order-confirmation-notifier.service';
import { OrderStatus } from '../../../enums/order-status.enum';
import { OrderConfirmationStatus } from '../enums/order-confirmation.enum';

const HOUR = 3600_000;

function setup(orders: any[], claimAffected = 1) {
    const execute = jest.fn().mockResolvedValue({ affected: claimAffected });
    const qb: any = { update: () => qb, set: () => qb, where: () => qb, execute };
    const repo = { find: jest.fn().mockResolvedValue(orders), createQueryBuilder: () => qb };
    const notifications = { createOrderNotification: jest.fn() };
    const email = { sendOrderStatusUpdateEmail: jest.fn() };
    const notifier = new OrderConfirmationNotifier(
        { getRepository: () => repo } as unknown as DataSource,
        notifications as any,
        email as any
    );
    return { notifier, notifications, email, execute };
}

const pending = (hoursLeft: number, sent = 0) => ({
    id: 'o-1',
    orderId: 'BB1',
    userId: 'cust-1',
    status: OrderStatus.PENDING,
    paymentMethod: 'COD',
    confirmationStatus: OrderConfirmationStatus.PENDING,
    confirmationDeadline: new Date(Date.now() + hoursLeft * HOUR),
    confirmationRemindersSent: sent,
    shippingAddress: { name: 'Rahim', email: 'rahim@example.com' },
});

describe('OrderConfirmationNotifier', () => {
    it('sends the 24h reminder in-app and by email with a confirm link', async () => {
        const { notifier, notifications, email } = setup([pending(20)]);
        await notifier.sendDueReminders();

        expect(notifications.createOrderNotification).toHaveBeenCalledWith('cust-1', 'BB1', OrderStatus.PENDING, expect.stringMatching(/confirm your order/));
        expect(email.sendOrderStatusUpdateEmail).toHaveBeenCalledWith(
            expect.objectContaining({ to: 'rahim@example.com', viewOrderUrl: expect.stringMatching(/order-confirmation\/o-1\?token=/) })
        );
    });

    it('never sends the same reminder twice (claim lost, or already sent)', async () => {
        const lost = setup([pending(20)], 0);
        await lost.notifier.sendDueReminders();
        expect(lost.notifications.createOrderNotification).not.toHaveBeenCalled();

        const sent = setup([pending(20, 1)]);
        await sent.notifier.sendDueReminders();
        // level 1 already sent; level 2 (2h before) is not due with 20h left
        expect(sent.execute).not.toHaveBeenCalled();
        expect(sent.notifications.createOrderNotification).not.toHaveBeenCalled();
    });

    it('sends the final reminder within 2 hours of the deadline', async () => {
        const { notifier, notifications } = setup([pending(1.5, 1)]);
        await notifier.sendDueReminders();
        expect(notifications.createOrderNotification).toHaveBeenCalledWith('cust-1', 'BB1', OrderStatus.PENDING, expect.stringMatching(/^Last reminder/));
    });
});
