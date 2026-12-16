import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource, LessThanOrEqual } from 'typeorm';
import { Orders } from '../entity/order.entity';
import { OrderStatus } from '../../../enums/order-status.enum';
import { OrderConfirmationStatus } from '../enums/order-confirmation.enum';
import { NotificationService } from '../../notification/notification.service';
import { EmailService } from '../../email-service/email-sender.service';
import { GuestTokenUtil } from '../utils/guest-token.util';

/** Reminder n is due once the deadline is within this many hours. */
const REMINDERS: Array<{ level: 1 | 2; hoursBeforeDeadline: number }> = [
    { level: 1, hoursBeforeDeadline: 24 },
    { level: 2, hoursBeforeDeadline: 2 },
];
const BATCH = 50;

/**
 * Tells customers about the 48-hour confirmation window: a reminder 24h and 2h before the
 * deadline, and a notice when an order expires. In-app notification for signed-in customers,
 * email when the order has one. (SMS can be added here once an SMS gateway exists.)
 *
 * Best effort: a failed reminder never blocks expiry. Each reminder level is claimed with a
 * conditional update first, so two workers can never send the same reminder twice.
 */
@Injectable()
export class OrderConfirmationNotifier {
    private readonly logger = new Logger(OrderConfirmationNotifier.name);

    constructor(
        private readonly dataSource: DataSource,
        @Optional() private readonly notificationService?: NotificationService,
        @Optional() private readonly emailService?: EmailService
    ) {}

    async sendDueReminders(now: Date = new Date()): Promise<void> {
        const repo = this.dataSource.getRepository(Orders);
        for (const { level, hoursBeforeDeadline } of REMINDERS) {
            const due = await repo.find({
                where: {
                    status: OrderStatus.PENDING,
                    confirmationStatus: OrderConfirmationStatus.PENDING,
                    confirmationDeadline: LessThanOrEqual(new Date(now.getTime() + hoursBeforeDeadline * 3600_000)),
                    isDeleted: false,
                },
                order: { confirmationDeadline: 'ASC' },
                take: BATCH,
            });
            for (const order of due) {
                if ((order.confirmationRemindersSent ?? 0) >= level) continue;
                const msLeft = order.confirmationDeadline ? order.confirmationDeadline.getTime() - now.getTime() : -1;
                // Past the deadline is the worker's job; not yet within this reminder's window waits
                if (msLeft <= 0 || msLeft > hoursBeforeDeadline * 3600_000) continue;

                // Claim this level atomically; only the claimer sends
                const claim = await repo
                    .createQueryBuilder()
                    .update(Orders)
                    .set({ confirmationRemindersSent: level })
                    .where('id = :id AND confirmationRemindersSent < :level', { id: order.id, level })
                    .execute();
                if (!claim.affected) continue;

                await this.notify(order, level === 1 ? 'reminder' : 'final_reminder');
            }
        }
    }

    async notifyExpired(order: Orders): Promise<void> {
        await this.notify(order, 'expired');
    }

    private async notify(order: Orders, kind: 'reminder' | 'final_reminder' | 'expired'): Promise<void> {
        const isCod = !order.paymentMethod || ['COD', 'CASH_ON_DELIVERY'].includes(order.paymentMethod.toUpperCase());
        const deadline = order.confirmationDeadline
            ? order.confirmationDeadline.toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short' })
            : '';
        const action = isCod ? 'confirm your order' : 'complete the payment';
        const message =
            kind === 'expired'
                ? `Order #${order.orderId} was not confirmed within 48 hours and has expired. You can place it again any time.`
                : `${kind === 'final_reminder' ? 'Last reminder: please' : 'Please'} ${action} for #${order.orderId} by ${deadline} (Dhaka time), or it will expire and the items will be released.`;

        try {
            if (order.userId && this.notificationService) {
                await this.notificationService.createOrderNotification(
                    order.userId,
                    order.orderId,
                    kind === 'expired' ? OrderStatus.CANCELLED : order.status,
                    message
                );
            }
            const email = order.shippingAddress?.email;
            if (email && this.emailService) {
                const frontendUrl = process.env.FRONTEND_PUBLIC_URL || 'http://localhost:3000';
                // The signed order token lets a guest confirm or view the order from the email
                const token = GuestTokenUtil.generate(order.orderId, 7);
                await this.emailService.sendOrderStatusUpdateEmail({
                    to: email,
                    orderId: order.orderId,
                    customerName: order.shippingAddress?.name || 'Customer',
                    status: kind === 'expired' ? 'Expired' : 'Confirmation needed',
                    previousStatus: order.status,
                    totalAmount: order.totalAmount,
                    paymentMethod: order.paymentMethod,
                    note: message,
                    viewOrderUrl: `${frontendUrl}/order-confirmation/${order.id}?token=${encodeURIComponent(token)}`,
                });
            }
        } catch (err: any) {
            this.logger.warn(`[Order Confirmation] ${kind} notice for ${order.orderId} failed: ${err?.message}`);
        }
    }
}
