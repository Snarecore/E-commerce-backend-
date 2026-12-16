import {
    Body,
    Controller,
    Headers,
    HttpCode,
    HttpStatus,
    Post,
    Get,
    Query,
    Param,
    ParseUUIDPipe,
    Req,
    Res,
    BadRequestException,
    PayloadTooLargeException,
    UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { Public } from '../../decorators/public.decorator';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { RolesGuard } from '../../guards/role.guard';
import { CustomThrottlerGuard } from '../../guards/custom-throttler.guard';
import { TransactionIdUtil } from './utils/transaction-id.util';
import { Roles } from '../../decorators/role.decorator';
import { Role } from '../../enums/role.enum';
import { CONFIG } from '../../utils/config';
import { SslcommerzInitDto } from './dto/sslcommerz-init.dto';
import { PaymentFilterDto } from './dto/payment-filter.dto';
import { AdminPaymentReviewDto } from './dto/admin-payment-review.dto';
import { AdminPaymentListQueryDto, AdminRefundActionDto, InitiateAdminRefundDto, StripeInitDto } from './dto/admin-refund.dto';
import { PaymentsService } from './payments.service';
import { PaymentConfirmationService } from './services/payment-confirmation.service';
import { PaymentWebhookInboxService } from './services/payment-webhook-inbox.service';
import { PaymentEventSource, PaymentGateway } from './enums/payment.enum';
import { OptionalJwtAuthGuard } from '../../guards/optional-jwt-auth.guard';
import { GUEST_ORDER_TOKEN_HEADER } from '../order/utils/order-access.policy';
import { PermissionModule } from '../../decorators/permission.decorator';

interface RequestWithRawBody extends Request {
    rawBody?: Buffer;
    user?: any;
}

@PermissionModule('payments', { POST: 'update' })
@Controller({ path: 'payments', version: CONFIG.API_VERSION })
export class PaymentsController {
    constructor(
        private readonly paymentsService: PaymentsService,
        private readonly paymentConfirmationService: PaymentConfirmationService,
        private readonly paymentWebhookInboxService: PaymentWebhookInboxService,
        private readonly configService: ConfigService
    ) {}

    private getFrontendBaseUrl(explicitUrl?: string): string {
        return this.paymentsService.getFrontendBaseUrl(explicitUrl);
    }

    // ==========================================
    // Stripe Endpoints (order-first: POST /orders, then POST /payments/stripe/init)
    // ==========================================

    /**
     * Initializes a Stripe payment attempt for a given pre-created order (Order-First flow).
     * Enforces single active attempt policy and attempt-specific idempotency keys.
     */
    @Public()
    @UseGuards(OptionalJwtAuthGuard)
    @Post('stripe/init')
    async initiateStripe(
        @Body() body: StripeInitDto,
        @Headers(GUEST_ORDER_TOKEN_HEADER) guestToken: string | undefined,
        @Req() req: RequestWithRawBody
    ): Promise<{ clientSecret: string; orderId: string; tranId: string }> {
        return this.paymentsService.initiateStripePayment(body.orderId, req.user, guestToken);
    }

    @Public()
    @Post('webhook')
    @HttpCode(HttpStatus.OK)
    async handleWebhook(
        @Req() req: RequestWithRawBody,
        @Headers('stripe-signature') signature: string
    ): Promise<{ received: boolean }> {
        if (!signature) {
            throw new BadRequestException('Missing stripe-signature header');
        }

        const rawBody = req.rawBody;
        if (!rawBody) {
            throw new BadRequestException(
                'Raw body missing. Ensure NestFactory rawBody: true is enabled.'
            );
        }

        return this.paymentsService.handleWebhookEvent(rawBody, signature);
    }

    // ==========================================
    // SSLCommerz Endpoints
    // ==========================================

    /**
     * Initializes an SSLCommerz payment attempt for a given order.
     */
    @Public()
    @UseGuards(OptionalJwtAuthGuard)
    @Post('sslcommerz/init')
    async initiateSslcommerz(
        @Body() dto: SslcommerzInitDto,
        @Headers(GUEST_ORDER_TOKEN_HEADER) guestToken: string | undefined,
        @Req() req: RequestWithRawBody
    ): Promise<{ gatewayPageUrl: string; tranId: string; orderId: string }> {
        return this.paymentsService.initiateSslcommerzPayment(dto, req.user, req, guestToken);
    }

    /**
     * Browser Success Callback from SSLCommerz.
     * Validates payment and safely redirects user's browser back to Next.js order-confirmation page.
     */
    @Public()
    @Post('sslcommerz/success')
    async handleSslcommerzSuccess(
        @Body() body: any,
        @Res() res: Response
    ): Promise<void> {
        const valId = body?.val_id;
        const tranId = body?.tran_id;
        const frontendUrl = this.getFrontendBaseUrl(body?.value_a);

        if (!valId || !tranId) {
            res.redirect(303, `${frontendUrl}/cart?error=missing_payment_parameters`);
            return;
        }

        try {
            const result = await this.paymentConfirmationService.confirmPayment(
                valId,
                tranId,
                PaymentEventSource.BROWSER_CALLBACK,
                body
            );

            const targetOrderId =
                result.humanOrderId || result.orderId || (await this.paymentConfirmationService.resolveOrderRefForTranId(tranId));
            if (!targetOrderId) {
                res.redirect(303, `${frontendUrl}/cart?error=payment_processing_or_review`);
                return;
            }
            res.redirect(303, `${frontendUrl}/order-confirmation/${encodeURIComponent(targetOrderId)}?payment=success`);
        } catch {
            // Confirmation could not finish (held for review, gateway timeout, ...). The webhook and
            // reconciliation finish it later; send the customer to their order, never to the tranId.
            const orderRef = await this.paymentConfirmationService.resolveOrderRefForTranId(tranId);
            if (orderRef) {
                res.redirect(303, `${frontendUrl}/order-confirmation/${encodeURIComponent(orderRef)}?payment=processing_or_review`);
            } else {
                res.redirect(303, `${frontendUrl}/cart?error=payment_processing_or_review`);
            }
        }
    }

    /**
     * Browser Failure Callback from SSLCommerz.
     */
    @Public()
    @Post('sslcommerz/fail')
    async handleSslcommerzFail(
        @Body() body: any,
        @Res() res: Response
    ): Promise<void> {
        const tranId = body?.tran_id;
        const frontendUrl = this.getFrontendBaseUrl(body?.value_a);
        let targetId: string = tranId || '';

        if (tranId) {
            const failResult = await this.paymentConfirmationService.handleFailedAttempt(
                { tranId } as any,
                body,
                PaymentEventSource.BROWSER_CALLBACK
            );
            if (failResult?.humanOrderId) {
                targetId = failResult.humanOrderId;
            } else if (failResult?.orderId) {
                targetId = failResult.orderId;
            }
        }

        if (targetId === tranId) {
            targetId = (await this.paymentConfirmationService.resolveOrderRefForTranId(tranId)) || '';
        }
        if (!targetId) {
            res.redirect(303, `${frontendUrl}/cart?error=payment_failed`);
            return;
        }
        res.redirect(303, `${frontendUrl}/order-confirmation/${encodeURIComponent(targetId)}?payment=failed`);
    }

    /**
     * Browser Cancel Callback from SSLCommerz.
     */
    @Public()
    @Post('sslcommerz/cancel')
    async handleSslcommerzCancel(
        @Body() body: any,
        @Res() res: Response
    ): Promise<void> {
        const tranId = body?.tran_id;
        const frontendUrl = this.getFrontendBaseUrl(body?.value_a);
        let targetId: string = tranId || '';

        if (tranId) {
            const cancelResult = await this.paymentConfirmationService.handleCancelledAttempt(
                tranId,
                PaymentEventSource.BROWSER_CALLBACK,
                body
            );
            if (cancelResult?.humanOrderId) {
                targetId = cancelResult.humanOrderId;
            } else if (cancelResult?.orderId) {
                targetId = cancelResult.orderId;
            }
        }

        if (targetId === tranId) {
            targetId = (await this.paymentConfirmationService.resolveOrderRefForTranId(tranId)) || '';
        }
        if (!targetId) {
            res.redirect(303, `${frontendUrl}/cart?error=payment_cancelled`);
            return;
        }
        res.redirect(303, `${frontendUrl}/order-confirmation/${encodeURIComponent(targetId)}?payment=cancelled`);
    }

    /**
     * Server-to-Server Asynchronous IPN Webhook from SSLCommerz.
     * Fast-ACK via Durable Webhook Inbox pattern: stores raw webhook and ACKs immediately after durable commit.
     */
    @Public()
    @UseGuards(CustomThrottlerGuard)
    @Post('sslcommerz/ipn')
    @HttpCode(HttpStatus.OK)
    async handleSslcommerzIpn(
        @Body() body: any,
        @Req() req: RequestWithRawBody
    ): Promise<{ received: boolean; status: string; idempotencyKey?: string }> {
        // 1. Defense-in-depth physical stream/buffer check
        if (req.rawBody && req.rawBody.length > 10240) {
            throw new PayloadTooLargeException('Payload exceeds maximum permitted size of 10KB.');
        }

        const valId = String(body?.val_id || '').trim();
        const tranId = String(body?.tran_id || '').trim();

        if (!valId || !tranId) {
            throw new BadRequestException('Invalid IPN payload. val_id and tran_id are required.');
        }

        // 2. In-Memory format and length validation (Zero DB overhead)
        if (!TransactionIdUtil.isValidFormat(tranId)) {
            throw new BadRequestException('Malformed or unrecognized transaction identifier format.');
        }

        // 3. Targeted indexed B-Tree point lookup to prevent inbox spam
        const isKnown = await this.paymentsService.isKnownPaymentTransaction(tranId);
        if (!isKnown) {
            throw new BadRequestException('Transaction does not originate from this host.');
        }

        const ingestRes = await this.paymentWebhookInboxService.ingestWebhook(
            PaymentGateway.SSLCOMMERZ,
            'IPN_CALLBACK',
            body
        );

        return { received: true, status: 'QUEUED', idempotencyKey: ingestRes.idempotencyKey };
    }

    /**
     * Dedicated Admin Payment Query Endpoint with pagination, metrics, and multi-field search.
     */
    @Get('admin/all')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async getAllPayments(@Query() query: PaymentFilterDto) {
        return this.paymentsService.getAllPayments(query);
    }

    /**
     * Dedicated Admin Payment Metrics Aggregation Endpoint (Separated from list pagination).
     */
    @Get('admin/metrics')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async getPaymentMetrics() {
        return this.paymentsService.getPaymentMetrics();
    }

    /**
     * Query all payment attempts for a given order. Returns raw gateway events and refunds,
     * so it is admin-only.
     */
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    @Get('order/:orderId/attempts')
    async getOrderPaymentAttempts(
        @Param('orderId') orderId: string,
        @Req() req: RequestWithRawBody
    ) {
        return this.paymentsService.getPaymentAttemptsByOrder(orderId, req.user);
    }

    /**
     * Customer Payment Retry Endpoint (Zero-trust: amount/details fetched exclusively from server-side order).
     * Revives expired/cancelled orders if stock is available and initiates a fresh gateway session.
     */
    @Public()
    @UseGuards(OptionalJwtAuthGuard)
    @Post('order/:orderId/retry')
    async retryPayment(
        @Param('orderId') orderId: string,
        @Headers(GUEST_ORDER_TOKEN_HEADER) guestToken: string | undefined,
        @Req() req: RequestWithRawBody
    ) {
        return this.paymentsService.retryPayment(orderId, req.user, req, guestToken);
    }

    /**
     * Dedicated Admin Refund Query Endpoint with pagination and search.
     */
    @Get('admin/refunds')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async getAllRefunds(@Query() query: AdminPaymentListQueryDto) {
        return this.paymentsService.getAllRefunds(query);
    }

    /**
     * Dedicated Admin Refund Metrics Aggregation Endpoint (Separated from list pagination).
     */
    @Get('admin/refunds/metrics')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async getRefundMetrics() {
        return this.paymentsService.getRefundMetrics();
    }

    /**
     * Admin Initiates Refund for a payment (Full or Partial).
     * Enforces mathematical sum invariant, active refund barrier, and audit logging.
     */
    @Post('admin/refunds/initiate')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async initiateAdminRefund(
        @Body() body: InitiateAdminRefundDto,
        @Req() req: RequestWithRawBody
    ) {
        const adminUserId = req.user?.id || 'admin-system';
        return this.paymentsService.initiateAdminRefund(
            body.paymentId,
            body.amount,
            body.reason || 'Admin initiated refund',
            adminUserId,
            body.idempotencyKey
        );
    }

    /**
     * Admin Action on Refund (MARK_SUCCEEDED, MARK_FAILED).
     */
    @Post('admin/refunds/:refundId/action')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async adminRefundAction(
        @Param('refundId', ParseUUIDPipe) refundId: string,
        @Body() body: AdminRefundActionDto,
        @Req() req: RequestWithRawBody
    ) {
        const adminUserId = req.user?.id || 'admin-system';
        return this.paymentsService.adminRefundAction(
            refundId,
            body.action,
            body.reason || 'Admin refund status update',
            adminUserId
        );
    }

    /**
     * Query Payment Audit Logs (Immutable admin and financial action audit trail).
     */
    @Get('admin/audit-logs')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async getAuditLogs(
        @Query('paymentId') paymentId?: string,
        @Query('refundId') refundId?: string,
        @Query('action') action?: string,
        @Query('search') search?: string,
        @Query('page') page: number = 1,
        @Query('limit') limit: number = 20
    ) {
        return this.paymentsService.getAuditLogs({ paymentId, refundId, action, search, page, limit });
    }

    /**
     * Admin Review Action for flagged payments (APPROVE, REJECT, HOLD).
     */
    @Post('admin/:paymentId/review')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async adminReview(
        @Param('paymentId', ParseUUIDPipe) paymentId: string,
        @Body() body: AdminPaymentReviewDto,
        @Req() req: RequestWithRawBody
    ) {
        const adminUserId = req.user?.id || 'admin-system';
        return this.paymentsService.adminReviewAction(
            paymentId,
            body.action,
            body.reason,
            adminUserId,
            { externalRefundReference: body.externalRefundReference }
        );
    }

    /**
     * Admin Verified Gateway-First Reconciliation (Zero-lock gateway check -> amount/currency verification -> DB confirmation).
     */
    @Post('admin/:paymentId/reconcile')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async adminReconcile(
        @Param('paymentId', ParseUUIDPipe) paymentId: string,
        @Req() req: RequestWithRawBody
    ) {
        return this.paymentsService.adminVerifiedReconciliation(paymentId, req.user);
    }

    /**
     * Retrieves paginated dead-letter outbox events.
     */
    @Get('admin/outbox/dead-letter')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async getOutboxDeadLetterEvents(@Query() query: AdminPaymentListQueryDto) {
        return this.paymentsService.getOutboxDeadLetterEvents(query);
    }

    /**
     * Replays a dead-letter outbox event with atomic conditional check and immutable audit trail.
     */
    @Post('admin/outbox/:eventId/replay')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(Role.ADMIN)
    async replayOutboxEvent(
        @Param('eventId', ParseUUIDPipe) eventId: string,
        @Req() req: RequestWithRawBody
    ) {
        return this.paymentsService.replayOutboxEvent(eventId, req.user);
    }
}
