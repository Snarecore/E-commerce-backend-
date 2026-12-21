import { ProductPricingResolver } from "../../utils/pricing.engine";
import { allocateDiscountLargestRemainder, fromPaisa, toPaisa } from "../../utils/pricing-resolver.util";
import { HttpException, HttpStatus, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ResponseUtils, ApiResponse } from '../../utils/response.utils';
import * as crypto from 'crypto';
import { Between, DataSource, FindOptionsOrder, In, LessThanOrEqual, MoreThanOrEqual, Like, Not, QueryRunner } from 'typeorm';
import { Shipment } from '../courier/entities/shipment.entity';
import { CUSTOMER_SHIPMENT_LABELS, ShipmentStatus } from '../courier/enums/shipment-status.enum';
import { OrdersRepository } from './order.repository';
import { CreateOrdersDto } from './dto/create-order.dto';
import { OrdersInterface } from './type/order.type';
import { Orders } from './entity/order.entity';
import { OrdersFilterDto } from './dto/order-filter.dto';
import { OrdersFilter } from './type/order-filter.type';
import { UpdateOrdersDto } from './dto/update.order.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { UpdateCourierDto } from './dto/update-courier.dto';
import { UniqueCodeGeneratorService } from '../unique-code-generator/unique-code-generator.service';
import { OrderSummaryRepository } from '../order-summary/order-summary.repository';
import { OrderStatus, PaymentStatus } from '../../enums/order-status.enum';
import { CostSource } from '../../enums/profit-report.enum';
import { toSafeUser } from '../../utils/safe-user.utils';
import { User } from '../user/entities/user.entity';
import { ProductRepository } from '../inventory/product/product.repository';
import { Product } from '../inventory/product/entities/product.entity';
import { OrderSummary } from '../order-summary/entity/order-summary.entity';
import { unitAfterDiscount } from '../../utils/helper.utils';
import { NotificationService } from '../notification/notification.service';
import { CouponService } from '../coupon/coupon.service';
import { MegaDiscountRepository, SINGLETON_MEGA_DISCOUNT_ID } from '../setting/mega-discount/mega-discount.repository';
import { MegaDiscount } from '../setting/mega-discount/entities/mega-discount.entity';
import { GuestTokenUtil } from './utils/guest-token.util';
import { getStoreCurrency } from '../../configs/store-currency';
import { orderConfirmationDeadline } from '../../configs/order-confirmation-window';
import { OrderConfirmationSource, OrderConfirmationStatus } from './enums/order-confirmation.enum';
import { UnpaidOrderCancellationService } from './cancellation/unpaid-order-cancellation.service';
import { AdminPermissionService } from '../admin-permission/admin-permission.service';
import { resolveOrderAccess, toCustomerOrderView } from './utils/order-access.policy';
import { PaymentAttemptStatus } from '../payments/enums/payment.enum';
import { VerificationConsumptionService } from '../checkout-verification/services/verification-consumption.service';
import { VerificationOrchestratorService } from '../checkout-verification/services/verification-orchestrator.service';
import { GuestAccountClaimService } from '../checkout-verification/services/guest-account-claim.service';
import { normalizeBDPhone, isValidBDPhone } from '../../utils/phone-normalizer.util';
import { ConsumedVerification } from '../checkout-verification/interfaces/verification-provider.interface';

import { AuditLogService } from '../audit-log/audit-log.service';
import { AuditAction } from '../audit-log/constants/audit-action.enum';
import { AuditModule } from '../audit-log/constants/audit-module.enum';
import { AuditTargetType } from '../audit-log/constants/audit-target-type.enum';


const ALLOWED_ORDER_TRANSITIONS: Record<string, string[]> = {
    [OrderStatus.PENDING]: [OrderStatus.ORDER_PLACED, OrderStatus.PROCESSING, OrderStatus.SHIPPED, OrderStatus.REJECTED, OrderStatus.CANCELLED],
    [OrderStatus.ORDER_PLACED]: [OrderStatus.PROCESSING, OrderStatus.SHIPPED, OrderStatus.CANCELLED],
    [OrderStatus.PROCESSING]: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
    [OrderStatus.SHIPPED]: [OrderStatus.DELIVERED, OrderStatus.RETURNED],
    [OrderStatus.DELIVERED]: [OrderStatus.RETURNED],
    [OrderStatus.COMPLETED]: [OrderStatus.RETURNED],
    [OrderStatus.REJECTED]: [],
    [OrderStatus.CANCELLED]: [],
    [OrderStatus.RETURNED]: [],
    [OrderStatus.FAILED]: [],
};

const DEDUCTED_STATUS_GROUP = new Set([
    OrderStatus.PENDING,
    OrderStatus.ORDER_PLACED,
    OrderStatus.PROCESSING,
    OrderStatus.SHIPPED,
    OrderStatus.DELIVERED,
    OrderStatus.COMPLETED
]);

const RESTOCKED_STATUS_GROUP = new Set([
    OrderStatus.CANCELLED,
    OrderStatus.REJECTED,
    // Note: OrderStatus.RETURNED is deliberately excluded from blind automatic restock (P0 safety rule).
    // Returned items must go through ReturnInspection (Phase 5 / RMA) to verify condition before restock.
    OrderStatus.FAILED
]);

/** Statuses that move a pending order into fulfilment. */
const ORDER_FORWARD_STATUSES = new Set<string>([OrderStatus.ORDER_PLACED, OrderStatus.PROCESSING, OrderStatus.SHIPPED]);

/** Finished orders: nothing left to fulfil, pay or restock automatically, so they may be archived. */
const ARCHIVABLE_ORDER_STATUSES = new Set<OrderStatus>([
    OrderStatus.CANCELLED,
    OrderStatus.REJECTED,
    OrderStatus.FAILED,
    OrderStatus.DELIVERED,
    OrderStatus.COMPLETED,
    OrderStatus.RETURNED
]);

import { SocketService } from '../socket/socket.service';
import { SocketEvent, SOCKET_ROOMS } from '../socket/socket.constants';
import { BlacklistService } from '../risk/services/blacklist.service';
import { EmailService } from '../email-service/email-sender.service';
import { InventoryEngineService } from '../inventory-engine/services/inventory-engine.service';
import { StockMovementType, StockReferenceType } from '../../enums/stock-movement.enum';
import { releaseOrderStock, toReleaseMovements } from './stock/order-stock';
import { releaseCouponUsage } from '../coupon/coupon-usage.ledger';
import { PaidOrderApplier } from '../payments/services/paid-order-applier.service';
import { assertPurchasable, purchaseBlock, RequestedLine } from '../inventory/product/purchasable';
import { quoteDelivery } from '../../configs/delivery-zones';
import { isHumanActor, SHIP_TARGET_STATUSES, shipmentPaymentBlock } from './utils/ship-guard.policy';

@Injectable()
export class OrdersService {
    private readonly logger = new Logger(OrdersService.name);

    constructor(
        private readonly dataSource: DataSource,
        private readonly uniqueCodeGeneratorService: UniqueCodeGeneratorService,
        private readonly repository: OrdersRepository,
        private readonly orderSummaryRepository: OrderSummaryRepository,
        private readonly productRepository: ProductRepository,
        @Optional() private readonly notificationService?: NotificationService,
        @Optional() private readonly configService?: ConfigService,
        @Optional() private readonly couponService?: CouponService,
        @Optional() private readonly megaDiscountRepository?: MegaDiscountRepository,
        @Optional() private readonly auditLogService?: AuditLogService,
        @Optional() private readonly socketService?: SocketService,
        @Optional() private readonly blacklistService?: BlacklistService,
        @Optional() private readonly emailService?: EmailService,
        @Optional() private readonly inventoryEngineService?: InventoryEngineService,
        @Optional() private readonly verificationConsumptionService?: VerificationConsumptionService,
        @Optional() private readonly verificationOrchestratorService?: VerificationOrchestratorService,
        @Optional() private readonly guestAccountClaimService?: GuestAccountClaimService,
        @Optional() private readonly paidOrderApplier?: PaidOrderApplier,
        @Optional() private readonly unpaidCancellation?: UnpaidOrderCancellationService,
        @Optional() private readonly adminPermissionService?: AdminPermissionService
    ) {}

    /**
     * Authoritative backend calculation for Cart & Checkout order preview.
     * Database Single Source of Truth (SSOT) for unit prices, delivery fee, discounts, and total.
     */
    async calculateOrderPreview(dto: {
        items?: Array<{ productId?: string; id?: string; product?: string; quantity: number; size?: string }>;
        products?: Array<{ productId?: string; id?: string; product?: string; quantity: number; size?: string }>;
        shippingAddress?: { city?: string; phone?: string };
        city?: string;
        phone?: string;
        couponCode?: string;
        userId?: string;
    }): Promise<ApiResponse<any>> {
        try {
            const rawItems = (dto.items && dto.items.length > 0) ? dto.items : (dto.products || []);
            if (!rawItems || rawItems.length === 0) {
                return ResponseUtils.successResponseHandler(200, 'Order preview calculated.', 'data', {
                    subtotal: 0,
                    deliveryCharge: 0,
                    deliveryZone: 'inside_dhaka',
                    discountAmount: 0,
                    couponCode: null,
                    totalAmount: 0,
                    items: [],
                    canCheckout: false,
                    unavailableItems: []
                });
            }

            const productIds = rawItems
                .map((i: any) => i.productId || i.id || i.product)
                .filter(Boolean);

            let productMap = new Map<string, Product>();
            if (productIds.length > 0) {
                const fetchedProducts = await this.productRepository.findAll({
                    id: In(productIds)
                } as any);
                productMap = new Map<string, Product>(fetchedProducts.map(p => [p.id, p]));
            }

            let megaDiscountRecord: MegaDiscount | null = null;
            try {
                megaDiscountRecord = await this.dataSource.getRepository(MegaDiscount).findOne({
                    where: { id: SINGLETON_MEGA_DISCOUNT_ID }
                });
            } catch (err) {
                this.logger.error(`Mega discount lookup failed during preview: ${err instanceof Error ? err.message : String(err)}`);
                throw new HttpException(
                    'Pricing is temporarily unavailable. Please try again.',
                    HttpStatus.SERVICE_UNAVAILABLE
                );
            }

            let subtotal = 0;
            const calculatedItems: any[] = [];
            const unavailableItems: Array<{ productId: string; size?: string; code: string; message: string }> = [];

            for (const itemDto of rawItems) {
                const productId = itemDto.productId || itemDto.id || itemDto.product;
                const qty = Math.max(1, Number(itemDto.quantity) || 1);
                const lineSize = String((itemDto as any).size || (itemDto as any).selectedSize || '').trim();
                // Same rule order create enforces. A product that is no longer on sale is not priced,
                // so the preview total never includes something the order step would refuse.
                const block = purchaseBlock(productId ? productMap.get(productId) : null, [{ size: lineSize }]);
                if (block) {
                    unavailableItems.push({ productId: String(productId || ''), size: lineSize || undefined, code: block.code, message: block.message });
                }
                const product = block?.code === 'PRODUCT_UNAVAILABLE' ? null : productId ? productMap.get(productId) : null;

                const basePrice = product ? Number(product.price) || 0 : 0;
                const discountType = product?.discountType;
                const discountAmount = product ? Number(product.discountAmount) || 0 : 0;

                const unitPrice = product ? ProductPricingResolver.resolveUnitPrice({
                    price: basePrice,
                    discountType,
                    discountAmount
                }, megaDiscountRecord) : 0;

                const itemSubtotal = unitPrice * qty;
                subtotal += itemSubtotal;

                calculatedItems.push({
                    productId: product?.id || productId,
                    productName: (productId && productMap.get(productId)?.name) || 'Product',
                    productImage: (productId && productMap.get(productId)?.featuredImage) || '',
                    basePrice,
                    unitPrice,
                    quantity: qty,
                    itemSubtotal: Math.round((itemSubtotal + Number.EPSILON) * 100) / 100,
                    size: (itemDto as any).size || (itemDto as any).selectedSize || undefined,
                    purchasable: !block,
                    unavailableCode: block?.code ?? null,
                    unavailableReason: block?.message ?? null
                });
            }

            // Zone from the exact district, never from searching the address text.
            const delivery = quoteDelivery(dto.shippingAddress?.city || dto.city);
            const deliveryCharge = calculatedItems.length > 0 ? delivery.charge : 0;

            let discountAmount = 0;
            let merchandiseDiscountAmount = 0;
            let shippingDiscountAmount = 0;
            let validatedCouponCode: string | null = null;

            if (dto.couponCode && this.couponService) {
                try {
                    const validateRes = await this.couponService.calculateCouponPreview({
                        code: dto.couponCode.trim().toUpperCase(),
                        items: rawItems.map(i => ({ productId: String(i.productId || i.id || i.product || ''), quantity: Number(i.quantity) || 1 })),
                        deliveryZone: delivery.zone,
                        phone: dto.shippingAddress?.phone || dto.phone
                    }, dto.userId);
                    const data = validateRes?.data || validateRes;
                    if (data?.valid || data?.discountAmount !== undefined) {
                        discountAmount = Number(data.discountAmount) || 0;
                        merchandiseDiscountAmount =
                            data.merchandiseDiscountAmount !== undefined
                                ? Number(data.merchandiseDiscountAmount) || 0
                                : data.discountType === 'FREE_SHIPPING'
                                  ? 0
                                  : discountAmount;
                        shippingDiscountAmount =
                            data.shippingDiscountAmount !== undefined
                                ? Number(data.shippingDiscountAmount) || 0
                                : data.discountType === 'FREE_SHIPPING'
                                  ? discountAmount
                                  : 0;
                        validatedCouponCode = data.couponCode || dto.couponCode;
                    }
                } catch (err) {
                    // Propagate infrastructure / pricing availability errors (5xx or non-HTTP failures)
                    // instead of silently treating them as an invalid coupon.
                    if (!(err instanceof HttpException) || err.getStatus() >= 500) {
                        throw err;
                    }
                    this.logger.warn(`Coupon preview rejected for "${dto.couponCode}": ${err.message}`);
                    discountAmount = 0;
                    merchandiseDiscountAmount = 0;
                    shippingDiscountAmount = 0;
                }
            }

            const subtotalRounded = Math.round((subtotal + Number.EPSILON) * 100) / 100;
            const totalAmount = Math.max(
                0,
                Math.round((subtotalRounded - merchandiseDiscountAmount + deliveryCharge - shippingDiscountAmount + Number.EPSILON) * 100) / 100
            );

            const result = {
                subtotal: subtotalRounded,
                deliveryCharge,
                deliveryZone: delivery.zone,
                district: delivery.district,
                merchandiseDiscountAmount,
                shippingDiscountAmount,
                discountAmount,
                couponCode: validatedCouponCode,
                totalAmount,
                items: calculatedItems,
                // False while any line cannot be bought; the storefront should ask the customer to
                // remove or fix those lines before placing the order.
                canCheckout: unavailableItems.length === 0,
                unavailableItems
            };

            return ResponseUtils.successResponseHandler(200, 'Order preview calculated successfully.', 'data', result);
        } catch (error: unknown) {
            if (error instanceof HttpException) {
                throw error;
            }
            this.logger.error(
                'Failed to calculate order preview',
                error instanceof Error ? error.stack : String(error)
            );
            throw new HttpException(
                'Failed to calculate order preview.',
                HttpStatus.INTERNAL_SERVER_ERROR
            );
        }
    }

    /**
     * Builds deterministic SHA-256 fingerprint of customer checkout intent
     * (items, variants/sizes, quantities, coupon, and delivery destination).
     */
    private buildCustomerIntentFingerprint(dto: CreateOrdersDto, userId: string | null): string {
        const sortedItems = [...(dto.items || [])]
            .map((it) => ({
                productId: String(it.productId || (it as any).id || ''),
                quantity: Number(it.quantity || 1),
                size: String((it as any).size || (it as any).selectedSize || '')
            }))
            .sort((a, b) => a.productId.localeCompare(b.productId) || a.size.localeCompare(b.size));

        const canonicalPayload = {
            userId: String(userId || ''),
            items: sortedItems,
            couponCode: String(dto.couponCode || '').trim().toUpperCase(),
            shippingAddress: {
                address: String(dto.shippingAddress?.address || '').trim(),
                city: String(dto.shippingAddress?.city || '').trim(),
                phone: String(dto.shippingAddress?.phone || '').trim()
            }
        };

        return crypto.createHash('sha256').update(JSON.stringify(canonicalPayload)).digest('hex');
    }

    /**
     * Resolves the customer user ID using multi-level fallback:
     * 1. Explicit userId (from session / token)
     * 2. Registered user matching customer email
     * 3. Registered user matching canonical phone
     */
    private async resolveCustomerUserId(orderOrDto: {
        userId?: string | null;
        customerEmail?: string | null;
        email?: string | null;
        shippingAddress?: { email?: string | null; phone?: string | null } | null;
        phone?: string | null;
    }): Promise<string | null> {
        if (orderOrDto.userId && String(orderOrDto.userId).trim()) {
            return String(orderOrDto.userId).trim();
        }

        const email = (
            orderOrDto.shippingAddress?.email ||
            orderOrDto.customerEmail ||
            orderOrDto.email ||
            ''
        ).trim().toLowerCase();

        if (email && email.includes('@')) {
            try {
                const user = await this.dataSource.getRepository(User).findOne({
                    where: { email },
                    select: ['id']
                });
                if (user?.id) return user.id;
            } catch (err) {
                // Non-fatal: the order is still linked by email/phone later
                this.logger.debug?.(`User lookup failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        const rawPhone = (orderOrDto.shippingAddress?.phone || orderOrDto.phone || '').trim();
        if (rawPhone) {
            try {
                const canonicalPhone = normalizeBDPhone(rawPhone);
                if (canonicalPhone) {
                    const user = await this.dataSource.getRepository(User).findOne({
                        where: { phone: canonicalPhone },
                        select: ['id']
                    });
                    if (user?.id) return user.id;
                }
            } catch (err) {
                // Non-fatal: the order is still linked by email/phone later
                this.logger.debug?.(`User lookup failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        return null;
    }

    /**
     * @param options.placedByAdminId set when an admin places the order on the customer's behalf
     *        (e.g. converting an abandoned checkout after a phone call). The admin vouches for the
     *        phone number, so checkout OTP is not required; the admin id is logged for audit.
     * @param options.clientIp the customer's IP (from `getClientIp`), checked against IP blacklist
     *        entries. Not used for admin-placed orders, where the request IP is the admin's.
     */
    async create(
        dto: CreateOrdersDto,
        userId: string | null,
        options: { placedByAdminId?: string; clientIp?: string | null } = {}
    ): Promise<ApiResponse<OrdersInterface>> {
        try {
            const customerUserId = await this.resolveCustomerUserId({ userId, ...dto });
            // Pre-validate phone number and check verification policy
            const rawCustomerPhone = (dto.shippingAddress?.phone || dto.phone || '').trim();
            let canonicalCustomerPhone = '';
            if (rawCustomerPhone) {
                try {
                    canonicalCustomerPhone = normalizeBDPhone(rawCustomerPhone);
                } catch (phoneErr: any) {
                    throw new HttpException(phoneErr?.message || 'Invalid Bangladeshi mobile phone number.', HttpStatus.BAD_REQUEST);
                }
            }

            const requireOtpEnv = this.configService?.get<string>('REQUIRE_CHECKOUT_OTP') ?? process.env.REQUIRE_CHECKOUT_OTP;
            // Default to true so checkout requires verified phone even if no OTP env var is configured
            const requireOtpConfig = requireOtpEnv !== undefined ? requireOtpEnv.toLowerCase() === 'true' : true;
            const isOtpMandatory = requireOtpConfig && !options.placedByAdminId;
            if (options.placedByAdminId) {
                this.logger.log(`[Order Create] Order placed by admin ${options.placedByAdminId} on behalf of the customer (checkout OTP waived).`);
            }

            if (isOtpMandatory && !canonicalCustomerPhone) {
                throw new HttpException('A valid Bangladeshi mobile phone number is required to place an order.', HttpStatus.BAD_REQUEST);
            }

            // 1. Idempotency Check with Customer Intent Fingerprint Verification
            const intentFingerprint = this.buildCustomerIntentFingerprint(dto, userId);

            const replayed = await this.replayIdempotentOrder(dto, userId, intentFingerprint);
            if (replayed) return replayed;

            // 2. Payment method. Orders are always created unpaid; card payments start afterwards
            // via POST /payments/stripe/init (or SSLCommerz init), where the server sets the amount.
            // Client-supplied gateway IDs are rejected so a payment cannot be replayed or mismatched.
            const paymentMethodInput = (dto.paymentMethod || '').trim().toUpperCase();
            const paymentMarker = (dto.paymentIntentId || '').trim().toUpperCase();

            const isCOD = paymentMethodInput === 'COD' || paymentMarker === 'COD' || (!paymentMethodInput && !paymentMarker);
            const isSSLCommerz = paymentMethodInput === 'SSLCOMMERZ' || paymentMarker === 'SSLCOMMERZ';
            const isOrderFirstStripe =
                ['PENDING_STRIPE', 'ONLINE'].includes(paymentMarker) || (paymentMethodInput === 'ONLINE' && !paymentMarker);

            if (!isCOD && !isSSLCommerz && !isOrderFirstStripe) {
                throw new HttpException(
                    'Unsupported payment flow. Create the order first, then start payment with POST /payments/stripe/init.',
                    HttpStatus.BAD_REQUEST
                );
            }

            const finalPaymentMethod = isCOD ? 'COD' : isSSLCommerz ? 'SSLCOMMERZ' : dto.paymentMethod || 'Online';

            // 3. Process Items & Cart Aggregation with Positive Integer Checks
            const rawItems = dto.items && dto.items.length > 0 ? dto.items : dto.products || [];
            if (!rawItems || rawItems.length === 0) {
                throw new HttpException('Order must contain at least one item.', HttpStatus.BAD_REQUEST);
            }

            // Aggregate requirements by Product ID and Size (eliminates lost updates and variant drifts)
            const aggregatedMap = new Map<string, { totalQty: number; sizeMap: Map<string, number>; lines: RequestedLine[] }>();
            for (const itemDto of rawItems) {
                const pid = String(itemDto.productId || itemDto.id || itemDto.product || '').trim();
                if (!pid) {
                    throw new HttpException('Product ID is missing in order item.', HttpStatus.BAD_REQUEST);
                }
                const qty = Number(itemDto.quantity);
                if (!Number.isInteger(qty) || qty <= 0) {
                    throw new HttpException(`Invalid quantity for product ${pid}. Must be an integer >= 1.`, HttpStatus.BAD_REQUEST);
                }
                const selectedSize = String((itemDto as any).size || (itemDto as any).selectedSize || (itemDto as any).sizeName || (itemDto as any).colorSize || '').trim();

                if (!aggregatedMap.has(pid)) {
                    aggregatedMap.set(pid, { totalQty: 0, sizeMap: new Map(), lines: [] });
                }
                const entry = aggregatedMap.get(pid)!;
                entry.totalQty += qty;
                entry.lines.push({ size: selectedSize });
                if (selectedSize) {
                    entry.sizeMap.set(selectedSize, (entry.sizeMap.get(selectedSize) || 0) + qty);
                }
            }

            const sortedProductIds = Array.from(aggregatedMap.keys()).sort(); // 🔒 Deterministic Clustered PK Order (ASC)

            // 4. Execute Atomic Database Transaction with Controlled Deadlock / Lock-Timeout Retry Loop
            const MAX_RETRIES = 3;
            let attempt = 0;
            let savedOrderResult: Orders | null = null;
            let preparedItemsResult: Array<{ product: Product; quantity: number; unitPrice: number; selectedSize?: string }> = [];

            while (attempt < MAX_RETRIES) {
                attempt++;
                const queryRunner = this.dataSource.createQueryRunner();
                let isConnected = false;

                try {
                    await queryRunner.connect();
                    isConnected = true;
                    await queryRunner.startTransaction();

                    // Step 0: Refuse blacklisted customers (HARD_BLOCK on the phone, or on the IP for
                    // storefront orders). Fails closed: a lookup error aborts the order.
                    await this.assertNotHardBlocked(queryRunner, {
                        phone: canonicalCustomerPhone || rawCustomerPhone,
                        ip: options.placedByAdminId ? null : options.clientIp ?? null,
                    });

                    // Step A: Sequential Clustered-PK Row Locks in Strict ASC Order
                    const lockedProductMap = new Map<string, Product>();
                    for (const pid of sortedProductIds) {
                        const lockedProduct = await queryRunner.manager.findOne(Product, {
                            where: { id: pid, isDeleted: false },
                            lock: { mode: 'pessimistic_write' }
                        });

                        // On sale (active + approved) and, for sized products, every line names a valid size.
                        assertPurchasable(lockedProduct ?? { id: pid, isDeleted: true }, aggregatedMap.get(pid)!.lines);
                        lockedProductMap.set(pid, lockedProduct!);
                    }

                    // Step B: Domain Consistency & Stock Sufficiency Validation
                    for (const pid of sortedProductIds) {
                        const product = lockedProductMap.get(pid)!;
                        const req = aggregatedMap.get(pid)!;

                        const availableStock = (product.quantity === null || product.quantity === undefined)
                            ? Number.MAX_SAFE_INTEGER
                            : Number(product.quantity);

                        if (availableStock < req.totalQty) {
                            throw new HttpException(
                                `Insufficient stock for product "${product.name}". Requested: ${req.totalQty}, Available: ${availableStock}.`,
                                HttpStatus.BAD_REQUEST
                            );
                        }

                        // Size Variant Consistency Check
                        if (product.sizeStock && typeof product.sizeStock === 'object' && Object.keys(product.sizeStock).length > 0) {
                            for (const [sizeName, neededQty] of req.sizeMap.entries()) {
                                if (!(sizeName in product.sizeStock)) {
                                    throw new HttpException(
                                        `Size variant "${sizeName}" is invalid for product "${product.name}".`,
                                        HttpStatus.BAD_REQUEST
                                    );
                                }
                                const currentVariantQty = Number(product.sizeStock[sizeName]) || 0;
                                if (currentVariantQty < neededQty) {
                                    throw new HttpException(
                                        `Insufficient stock for size "${sizeName}" of product "${product.name}". Requested: ${neededQty}, Available: ${currentVariantQty}.`,
                                        HttpStatus.BAD_REQUEST
                                    );
                                }
                            }
                        }
                    }

                    // Step C: MegaDiscount & Pricing Resolution
                    let megaDiscountRecord: MegaDiscount | null = null;
                    // No fallback: pricing an order without a live discount would charge more than
                    // the preview showed. A failed lookup aborts the order transaction instead.
                    megaDiscountRecord = await queryRunner.manager.findOne(MegaDiscount, {
                        where: { id: SINGLETON_MEGA_DISCOUNT_ID }
                    });

                    const isMegaDiscountApplied = Boolean(megaDiscountRecord?.isActive && Number(megaDiscountRecord?.discountPercentage) > 0);
                    const megaDiscountPercentage = isMegaDiscountApplied ? Number(megaDiscountRecord?.discountPercentage) : null;

                    let subtotal = 0;
                    const preparedItems: Array<{
                        product: Product;
                        quantity: number;
                        unitPrice: number;
                        originalUnitPrice: number;
                        productDiscountAmount: number;
                        priceAfterProductDiscount: number;
                        megaDiscountAmount: number;
                        selectedSize?: string;
                    }> = [];

                    for (const itemDto of rawItems) {
                        const pid = String(itemDto.productId || itemDto.id || itemDto.product).trim();
                        const qty = Number(itemDto.quantity);
                        const selectedSize = ((itemDto as any).size || (itemDto as any).selectedSize || (itemDto as any).sizeName || (itemDto as any).colorSize || '').trim();
                        const product = lockedProductMap.get(pid)!;

                        const breakdown = ProductPricingResolver.resolveBreakdown({
                            price: Number(product.price) || 0,
                            discountType: product.discountType,
                            discountAmount: Number(product.discountAmount) || 0
                        }, megaDiscountRecord);
                        const unitPrice = breakdown.sellingPrice;

                        subtotal += unitPrice * qty;

                        preparedItems.push({
                            product,
                            quantity: qty,
                            unitPrice,
                            originalUnitPrice: breakdown.originalPrice,
                            productDiscountAmount: breakdown.productDiscountAmount,
                            priceAfterProductDiscount: breakdown.priceAfterProductDiscount,
                            megaDiscountAmount: breakdown.megaDiscountAmount,
                            selectedSize: selectedSize || undefined
                        });
                    }

                    // Floor price: an order whose merchandise is free (100% product/mega discount, ৳0
                    // price) is never accepted; a coupon is separately capped by capCouponDiscount.
                    if (subtotal <= 0) {
                        throw new HttpException(
                            {
                                statusCode: HttpStatus.BAD_REQUEST,
                                code: 'ORDER_TOTAL_TOO_LOW',
                                message: 'This order cannot be placed because its items have no payable price. Please contact support.',
                            },
                            HttpStatus.BAD_REQUEST
                        );
                    }

                    // Delivery charge from the exact shipping district (same rule as the preview).
                    const deliveryCharge = quoteDelivery(dto.shippingAddress?.city).charge;

                    const uniqueOrderId = await this.uniqueCodeGeneratorService.getUniqueOrderId();

                    // Step C: Atomically consume phone verification challenge inside the transaction
                    let consumedVerification: ConsumedVerification | null = null;
                    if (this.verificationConsumptionService && (dto.verificationId || dto.firebaseIdToken || dto.otpCode)) {
                        let vId = dto.verificationId;
                        if (!vId && (dto.firebaseIdToken || dto.otpCode) && this.verificationOrchestratorService) {
                            const confirmed = await this.verificationOrchestratorService.confirmVerification({
                                phone: canonicalCustomerPhone,
                                firebaseIdToken: dto.firebaseIdToken,
                                otpCode: dto.otpCode
                            });
                            vId = confirmed.verificationId;
                        }

                        if (vId) {
                            consumedVerification = await this.verificationConsumptionService.consumeVerificationInTransaction(
                                queryRunner,
                                vId,
                                canonicalCustomerPhone,
                                uniqueOrderId
                            );
                        }
                    }

                    if (isOtpMandatory && !consumedVerification) {
                        throw new HttpException(
                            'Phone verification is required to place an order. Please complete OTP verification.',
                            HttpStatus.BAD_REQUEST
                        );
                    }

                    let discountAmount = 0;
                    let merchandiseDiscountAmount = 0;
                    let shippingDiscountAmount = 0;
                    let couponId: string | null = null;
                    let couponCode: string | null = null;

                    if (dto.couponCode && this.couponService) {
                        const couponRes = await this.couponService.redeemCouponInTransaction(
                            queryRunner,
                            dto.couponCode,
                            subtotal,
                            deliveryCharge,
                            customerUserId || userId,
                            uniqueOrderId,
                            canonicalCustomerPhone
                        );
                        couponId = couponRes.couponId;
                        couponCode = couponRes.couponCode;
                        discountAmount = couponRes.discountAmount;
                        merchandiseDiscountAmount =
                            couponRes.merchandiseDiscountAmount !== undefined
                                ? couponRes.merchandiseDiscountAmount
                                : couponRes.discountType === 'FREE_SHIPPING'
                                  ? 0
                                  : discountAmount;
                        shippingDiscountAmount =
                            couponRes.shippingDiscountAmount !== undefined
                                ? couponRes.shippingDiscountAmount
                                : couponRes.discountType === 'FREE_SHIPPING'
                                  ? discountAmount
                                  : 0;
                    }

                    const subtotalRounded = Math.round((subtotal + Number.EPSILON) * 100) / 100;
                    const totalAmount = Math.max(
                        0,
                        Math.round((subtotalRounded - merchandiseDiscountAmount + deliveryCharge - shippingDiscountAmount + Number.EPSILON) * 100) / 100
                    );

                    const nowIso = new Date().toISOString();

                    const initialStatusHistory = [
                        {
                            status: OrderStatus.PENDING,
                            timestamp: nowIso,
                            updatedBy: 'system',
                            note: couponCode
                                ? `Order submitted with coupon ${couponCode} (-৳${discountAmount}) - Pending Admin Approval`
                                : 'Order submitted by customer - Pending Admin Approval'
                        }
                    ];

                    const consolidatedShippingAddress = {
                        ...(dto.shippingAddress || {}),
                        name: dto.shippingAddress?.name || dto.name || '',
                        phone: dto.shippingAddress?.phone || dto.phone || '',
                        address: dto.shippingAddress?.address || dto.address || '',
                        city: dto.shippingAddress?.city || '',
                        email: dto.shippingAddress?.email || dto.email || dto.customerEmail || ''
                    };

                    const isCodOrder = !finalPaymentMethod || ['COD', 'CASH_ON_DELIVERY'].includes(finalPaymentMethod.toUpperCase());
                    const confirmationDeadline = orderConfirmationDeadline();

                    // Calculate line allocations once in integer paisa and verify financial invariants
                    // before persisting to both authoritativeSnapshot and relational columns.
                    const lineSubtotalsPaisa = preparedItems.map((p) => toPaisa(p.unitPrice) * p.quantity);
                    const merchandiseSubtotalPaisa = toPaisa(subtotalRounded);
                    const merchandiseDiscountPaisa = toPaisa(merchandiseDiscountAmount);
                    const shippingDiscountPaisa = toPaisa(shippingDiscountAmount);
                    const deliveryChargePaisa = toPaisa(deliveryCharge);
                    const allocatedDiscountsPaisa = allocateDiscountLargestRemainder(
                        lineSubtotalsPaisa,
                        merchandiseDiscountPaisa
                    );

                    const financialItems = preparedItems.map((p, idx) => {
                        const linePaisa = lineSubtotalsPaisa[idx];
                        const allocPaisa = allocatedDiscountsPaisa[idx] ?? 0;
                        const netPaisa = linePaisa - allocPaisa;
                        if (allocPaisa < 0 || allocPaisa > linePaisa || netPaisa < 0) {
                            this.logger.error(
                                `Financial invariant violated for order ${uniqueOrderId} line ${idx}: linePaisa=${linePaisa}, allocPaisa=${allocPaisa}`
                            );
                            throw new HttpException(
                                'Order pricing validation failed. Please try again.',
                                HttpStatus.INTERNAL_SERVER_ERROR
                            );
                        }
                        return {
                            ...p,
                            lineSubtotal: fromPaisa(linePaisa),
                            allocatedCouponDiscount: fromPaisa(allocPaisa),
                            netLineAmount: fromPaisa(netPaisa),
                            unitCostPrice: Number(p.product.cost) > 0 ? Number(p.product.cost) : 0
                        };
                    });

                    const sumLineSubtotalsPaisa = lineSubtotalsPaisa.reduce((sum, v) => sum + v, 0);
                    const sumAllocatedPaisa = allocatedDiscountsPaisa.reduce((sum, v) => sum + v, 0);
                    const sumNetLinePaisa = financialItems.reduce((sum, f) => sum + toPaisa(f.netLineAmount), 0);
                    const expectedTotalPaisa = Math.max(
                        0,
                        merchandiseSubtotalPaisa - merchandiseDiscountPaisa + deliveryChargePaisa - shippingDiscountPaisa
                    );
                    if (
                        sumLineSubtotalsPaisa !== merchandiseSubtotalPaisa ||
                        sumAllocatedPaisa !== Math.min(merchandiseDiscountPaisa, merchandiseSubtotalPaisa) ||
                        sumNetLinePaisa !== merchandiseSubtotalPaisa - sumAllocatedPaisa ||
                        shippingDiscountPaisa > deliveryChargePaisa ||
                        toPaisa(totalAmount) !== expectedTotalPaisa
                    ) {
                        this.logger.error(
                            `Order financial invariant violated for ${uniqueOrderId}: sumLines=${sumLineSubtotalsPaisa}, subtotal=${merchandiseSubtotalPaisa}, sumAlloc=${sumAllocatedPaisa}, merchDisc=${merchandiseDiscountPaisa}, sumNet=${sumNetLinePaisa}, shipDisc=${shippingDiscountPaisa}, delivery=${deliveryChargePaisa}, total=${toPaisa(totalAmount)}, expected=${expectedTotalPaisa}`
                        );
                        throw new HttpException(
                            'Order pricing validation failed. Please try again.',
                            HttpStatus.INTERNAL_SERVER_ERROR
                        );
                    }

                    const orderEntity = queryRunner.manager.create(Orders, {
                        orderId: uniqueOrderId,
                        userId: customerUserId || userId || null,
                        paymentMethod: finalPaymentMethod,
                        paymentIntentId: null as any,
                        totalAmount,
                        subtotal: subtotalRounded,
                        deliveryCharge,
                        couponId,
                        couponCode,
                        discountAmount,
                        merchandiseDiscountAmount,
                        shippingDiscountAmount,
                        megaDiscountApplied: isMegaDiscountApplied,
                        megaDiscountPercentage: megaDiscountPercentage,
                        currency: getStoreCurrency(),
                        status: OrderStatus.PENDING,
                        paymentStatus: PaymentStatus.PENDING,
                        shippingAddress: consolidatedShippingAddress,
                        specialNote: dto.specialNote || null,
                        idempotencyKey: dto.idempotencyKey || null,
                        customerIntentFingerprint: intentFingerprint,
                        isPhoneVerified: Boolean(consumedVerification),
                        verifiedPhone: consumedVerification ? consumedVerification.phone : (canonicalCustomerPhone || null),
                        phoneVerifiedAt: consumedVerification ? consumedVerification.verifiedAt : null,
                        verificationProvider: consumedVerification ? consumedVerification.provider : null,
                        verificationChallengeId: consumedVerification ? consumedVerification.verificationId : null,
                        authoritativeSnapshot: {
                            version: 2,
                            currency: getStoreCurrency(),
                            subtotal: subtotalRounded,
                            merchandiseSubtotal: subtotalRounded,
                            merchandiseDiscountAmount,
                            shippingDiscountAmount,
                            deliveryCharge,
                            discountAmount,
                            totalAmount,
                            calculatedItems: financialItems.map((f) => ({
                                productId: f.product.id,
                                originalUnitPrice: f.originalUnitPrice,
                                productDiscountAmount: f.productDiscountAmount,
                                priceAfterProductDiscount: f.priceAfterProductDiscount,
                                megaDiscountAmount: f.megaDiscountAmount,
                                sellingUnitPrice: f.unitPrice,
                                unitPrice: f.unitPrice,
                                quantity: f.quantity,
                                size: f.selectedSize || '',
                                lineSubtotal: f.lineSubtotal,
                                allocatedCouponDiscount: f.allocatedCouponDiscount,
                                netLineAmount: f.netLineAmount,
                                unitCostPrice: f.unitCostPrice
                            }))
                        },
                        // Online: the payment window. COD: no payment window, confirmation below applies.
                        orderPaymentExpiresAt: isCodOrder ? null : confirmationDeadline,
                        // Every order holds stock for 48h until confirmed (customer for COD, payment for
                        // online). An order an admin places after a phone call is confirmed by that call.
                        ...(options.placedByAdminId
                            ? {
                                  confirmationStatus: OrderConfirmationStatus.CONFIRMED,
                                  confirmedAt: new Date(),
                                  confirmedBy: OrderConfirmationSource.ADMIN
                              }
                            : { confirmationStatus: OrderConfirmationStatus.PENDING, confirmationDeadline }),
                        statusHistory: initialStatusHistory
                    } as any);

                    const savedOrder = await queryRunner.manager.save(orderEntity);

                    for (const prepItem of financialItems) {
                        const unitCostPrice = prepItem.unitCostPrice;
                        const totalCost = Number((unitCostPrice * prepItem.quantity).toFixed(2));
                        const costSource = unitCostPrice > 0 ? CostSource.SNAPSHOT : CostSource.UNKNOWN;

                        const summaryEntity = queryRunner.manager.create(OrderSummary, {
                            orderId: savedOrder.id,
                            productId: prepItem.product.id,
                            productName: prepItem.product.name,
                            productImage: prepItem.product.featuredImage || '',
                            price: prepItem.unitPrice,
                            quantity: prepItem.quantity,
                            allocatedCouponDiscount: prepItem.allocatedCouponDiscount,
                            netLineAmount: prepItem.netLineAmount,
                            unitCostPrice,
                            totalCost,
                            costSource,
                            snapshotMainCategoryId: prepItem.product.mainCategoryId || null,
                            snapshotFirstCategoryId: prepItem.product.firstCategoryId || null,
                            snapshotSecondCategoryId: prepItem.product.secondCategoryId || null,
                            size: prepItem.selectedSize || null,
                            selectedSize: prepItem.selectedSize || null
                        } as any);
                        await queryRunner.manager.save(summaryEntity);
                    }

                    // Step D: Atomic Stock Deductions in Strict ASC Primary Key Order
                    for (const pid of sortedProductIds) {
                        const product = lockedProductMap.get(pid)!;
                        const req = aggregatedMap.get(pid)!;

                        let updatedSizeStock = product.sizeStock;
                        if (updatedSizeStock && typeof updatedSizeStock === 'object') {
                            updatedSizeStock = { ...updatedSizeStock };
                            for (const [sizeName, qtyNeeded] of req.sizeMap.entries()) {
                                const currentVariantQty = Number(updatedSizeStock[sizeName]) || 0;
                                updatedSizeStock[sizeName] = Math.max(0, currentVariantQty - qtyNeeded);
                            }
                        }

                        const newTotalQty = (product.quantity !== null && product.quantity !== undefined)
                            ? Math.max(0, (product.quantity || 0) - req.totalQty)
                            : 0;

                        await queryRunner.manager.update(Product, product.id, {
                            quantity: newTotalQty,
                            sizeStock: updatedSizeStock
                        });

                        product.quantity = newTotalQty;
                        product.sizeStock = updatedSizeStock;

                        if (this.inventoryEngineService) {
                            for (const [sizeName, qtyNeeded] of req.sizeMap.entries()) {
                                const prevVariantQty = (product.sizeStock && typeof product.sizeStock === 'object')
                                    ? (Number(product.sizeStock[sizeName]) || 0) + qtyNeeded
                                    : (Number(product.quantity) || 0) + qtyNeeded;

                                await this.inventoryEngineService.recordMovement({
                                    productId: product.id,
                                    sku: product.sku || null,
                                    size: sizeName || null,
                                    movementType: StockMovementType.SALE_DISPATCH,
                                    quantityChange: -qtyNeeded,
                                    onHandBefore: prevVariantQty,
                                    onHandAfter: Math.max(0, prevVariantQty - qtyNeeded),
                                    referenceType: StockReferenceType.ORDER,
                                    referenceId: savedOrder.orderId,
                                    note: `Order ${savedOrder.orderId} dispatch deduction`
                                }, queryRunner.manager);
                            }
                        }
                    }

                    if (this.notificationService) {
                        const customerName = dto.shippingAddress?.name || 'Customer';
                        await this.notificationService.createAdminOrderNotification(
                            queryRunner.manager,
                            {
                                orderId: savedOrder.id,
                                orderNumber: savedOrder.orderId,
                                customerName,
                                totalAmount: savedOrder.totalAmount,
                                paymentMethod: finalPaymentMethod
                            }
                        );
                    }

                    if (dto.checkoutSessionToken && dto.checkoutSessionToken.trim()) {
                        try {
                            const tokenHash = crypto.createHash('sha256').update(dto.checkoutSessionToken.trim()).digest('hex');
                            await queryRunner.manager
                                .createQueryBuilder()
                                .update('incomplete_checkouts')
                                .set({
                                    status: 'converted',
                                    convertedOrderId: savedOrder.id,
                                    convertedAt: new Date(),
                                })
                                .where('sessionTokenHash = :tokenHash', { tokenHash })
                                .andWhere('status IN (:...convStatuses)', { convStatuses: ['active', 'abandoned'] })
                                .execute();
                        } catch (checkoutErr: any) {
                            this.logger.warn(`[Order Create] Incomplete checkout auto-conversion non-fatal check: ${checkoutErr?.message}`);
                        }
                    }

                    await queryRunner.commitTransaction();
                    savedOrderResult = savedOrder;
                    preparedItemsResult = preparedItems;
                    break; // Succeeded! Exit retry loop
                } catch (error: any) {
                    if (isConnected && queryRunner.isTransactionActive !== false) {
                        try {
                            await queryRunner.rollbackTransaction();
                        } catch (rbErr: any) {
                            this.logger.error(`[Order Create] Failed to rollback transaction: ${rbErr?.message}`);
                        }
                    }

                    const driverError = error?.driverError || error;
                    const errno = driverError?.errno || error?.errno;
                    const code = driverError?.code || error?.code;
                    const isDeadlock = errno === 1213 || code === 'ER_LOCK_DEADLOCK';
                    const isLockTimeout = errno === 1205 || code === 'ER_LOCK_WAIT_TIMEOUT';

                    if ((isDeadlock || isLockTimeout) && attempt < MAX_RETRIES) {
                        this.logger.warn(`[Order Create Concurrency] Contention detected (errno: ${errno}, code: ${code}) on attempt ${attempt}/${MAX_RETRIES}. Retrying with jittered exponential backoff...`);
                        const jitter = Math.floor(Math.random() * 50) + attempt * 50; // 50ms - 150ms backoff
                        await new Promise((resolve) => setTimeout(resolve, jitter));
                        continue;
                    }
                    throw error;
                } finally {
                    if (isConnected && queryRunner.isReleased !== true) {
                        try {
                            await queryRunner.release();
                        } catch (relErr: any) {
                            this.logger.error(`[Order Create] Failed to release query runner: ${relErr?.message}`);
                        }
                    }
                }
            }

            if (!savedOrderResult) {
                throw new HttpException('Unable to complete order transaction due to repeated concurrency contention.', HttpStatus.CONFLICT);
            }

            const effectiveCustomerUserId = savedOrderResult.userId || customerUserId;

            if (this.socketService) {
                try {
                    this.socketService.emitToRoom(SOCKET_ROOMS.ADMIN_ROOM, SocketEvent.ORDER_CREATED, {
                        orderId: savedOrderResult.id,
                        orderNumber: savedOrderResult.orderId,
                        totalAmount: savedOrderResult.totalAmount,
                        createdAt: savedOrderResult.createdAt ? new Date(savedOrderResult.createdAt).toISOString() : new Date().toISOString()
                    });

                    if (effectiveCustomerUserId) {
                        const customerOrderPayload = {
                            orderId: savedOrderResult.id,
                            rawOrderId: savedOrderResult.orderId,
                            orderNumber: savedOrderResult.orderId,
                            status: savedOrderResult.status || OrderStatus.PENDING,
                            totalAmount: savedOrderResult.totalAmount,
                            changedAt: savedOrderResult.createdAt ? new Date(savedOrderResult.createdAt).toISOString() : new Date().toISOString(),
                            createdAt: savedOrderResult.createdAt ? new Date(savedOrderResult.createdAt).toISOString() : new Date().toISOString(),
                            note: 'Order placed successfully'
                        };
                        this.socketService.emitToRoom(SOCKET_ROOMS.USER(effectiveCustomerUserId), SocketEvent.ORDER_CREATED, customerOrderPayload);
                        this.socketService.emitToRoom(SOCKET_ROOMS.USER(effectiveCustomerUserId), SocketEvent.ORDER_STATUS_UPDATED, customerOrderPayload);
                    }

                    for (const prepItem of preparedItemsResult) {
                        if (prepItem.product?.id) {
                            this.socketService.emitToRoom(
                                SOCKET_ROOMS.PRODUCT(prepItem.product.id),
                                SocketEvent.STOCK_UPDATED,
                                {
                                    productId: prepItem.product.id,
                                    sizeStock: prepItem.product.sizeStock || null,
                                    totalQuantity: prepItem.product.quantity || 0
                                }
                            );
                        }
                    }
                } catch (socketErr) {
                    // Socket emission failure must not abort successful DB response
                }
            }

            // Customer in-app notification for order placement
            if (this.notificationService && effectiveCustomerUserId) {
                try {
                    const displayNum = savedOrderResult.orderId || savedOrderResult.id;
                    const amountStr = Number(savedOrderResult.totalAmount) ? ` Total: ৳${Number(savedOrderResult.totalAmount).toLocaleString()}` : '';
                    await this.notificationService.createOrderNotification(
                        effectiveCustomerUserId,
                        displayNum,
                        'Order Placed',
                        `Your order #${displayNum} has been placed successfully!${amountStr}. We are preparing your order.`
                    );
                } catch (notifErr: any) {
                    this.logger.warn(`[Order Create] Customer notification dispatch non-fatal failure: ${notifErr?.message}`);
                }
            }

            // Asynchronous, Non-blocking Order Confirmation Email Dispatch
            if (this.emailService) {
                try {
                    const recipientEmail =
                        savedOrderResult.shippingAddress?.email ||
                        dto.email ||
                        (dto as any).customerEmail ||
                        (savedOrderResult.user as any)?.email;

                    if (recipientEmail && typeof recipientEmail === 'string' && recipientEmail.includes('@')) {
                        const customerName =
                            savedOrderResult.shippingAddress?.name ||
                            dto.name ||
                            (savedOrderResult.user as any)?.name ||
                            'Valued Customer';

                        const frontendUrl =
                            this.configService?.get<string>('FRONTEND_PUBLIC_URL') ||
                            process.env.FRONTEND_PUBLIC_URL ||
                            'http://localhost:3000';

                        const emailItems = (preparedItemsResult || []).map((p: any) => ({
                            name: p.product?.name || 'Fashion Item',
                            quantity: p.quantity || 1,
                            price: p.unitPrice || 0,
                            size: p.selectedSize || undefined,
                            productImage: p.product?.featuredImage || ''
                        }));

                        try {
                            await Promise.race([
                                this.emailService.sendOrderConfirmationEmail({
                                    to: recipientEmail.trim(),
                                    orderId: savedOrderResult.orderId || savedOrderResult.id,
                                    customerName,
                                    totalAmount: savedOrderResult.totalAmount,
                                    subtotal: savedOrderResult.subtotal,
                                    deliveryCharge: savedOrderResult.deliveryCharge,
                                    discountAmount: savedOrderResult.discountAmount,
                                    paymentMethod: savedOrderResult.paymentMethod || 'COD',
                                    paymentStatus: savedOrderResult.paymentStatus || 'Pending',
                                    shippingAddress: savedOrderResult.shippingAddress,
                                    items: emailItems,
                                    createdAt: savedOrderResult.createdAt ? new Date(savedOrderResult.createdAt).toLocaleDateString('en-US', { dateStyle: 'medium' }) : undefined,
                                    viewOrderUrl: `${frontendUrl}/order-confirmation/${savedOrderResult.orderId || savedOrderResult.id}`
                                }),
                                new Promise((_, reject) => setTimeout(() => reject(new Error('Email dispatch timed out')), 4000))
                            ]);
                        } catch (emailErr: any) {
                            this.logger.warn(`[Order Create] Failed to send order confirmation email: ${emailErr?.message}`);
                        }
                    }
                } catch (emailPrepErr: any) {
                    this.logger.warn(`[Order Create] Error preparing order confirmation email: ${emailPrepErr?.message}`);
                }
            }

            let accountClaimToken: string | null = null;
            if (!userId && this.guestAccountClaimService && savedOrderResult.orderId && canonicalCustomerPhone) {
                try {
                    accountClaimToken = await this.guestAccountClaimService.issueClaimToken(
                        savedOrderResult.orderId,
                        canonicalCustomerPhone
                    );
                } catch (claimErr: any) {
                    this.logger.warn(`[Order Create] Failed to generate account claim token: ${claimErr?.message}`);
                }
            }

            const guestAccessToken = GuestTokenUtil.generate(savedOrderResult.orderId, 7);
            const responseData = {
                ...savedOrderResult,
                guestAccessToken,
                accountClaimToken
            };

            return ResponseUtils.successResponseHandler(201, 'Order created successfully.', 'data', responseData);
        } catch (error: unknown) {
            if (error instanceof HttpException) throw error;
            const driverError = (error as any)?.driverError || error;
            const errno = driverError?.errno || (error as any)?.errno;
            const code = driverError?.code || (error as any)?.code;
            if (errno === 1213 || code === 'ER_LOCK_DEADLOCK' || errno === 1205 || code === 'ER_LOCK_WAIT_TIMEOUT') {
                throw new HttpException('High concurrency detected on stock reservation. Please try placing your order again in a few moments.', HttpStatus.CONFLICT);
            }
            // Two concurrent submits with the same key: the loser hits the unique index after the
            // winner committed, so it answers with the winner's order instead of a 500.
            if ((errno === 1062 || code === 'ER_DUP_ENTRY') && dto.idempotencyKey) {
                const replayed = await this.replayIdempotentOrder(
                    dto,
                    userId,
                    this.buildCustomerIntentFingerprint(dto, userId)
                );
                if (replayed) return replayed;
            }
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    /** Refuses to ship a flagged/blacklisted customer's order. Fails closed when risk data cannot be read. */
    private async assertNoRiskHold(order: Orders): Promise<void> {
        if (!this.blacklistService) return;
        let shipping: any = order.shippingAddress;
        if (typeof shipping === 'string') {
            try { shipping = JSON.parse(shipping); } catch { shipping = {}; }
        }
        let risk: Awaited<ReturnType<BlacklistService['evaluateRiskForCustomer']>>;
        try {
            risk = await this.blacklistService.evaluateRiskForCustomer(
                { phone: shipping?.phone || '', email: shipping?.email || order.user?.email || '', ipAddress: '' },
                { failClosed: true }
            );
        } catch {
            throw new HttpException('Customer risk check is unavailable right now. Try again shortly.', HttpStatus.SERVICE_UNAVAILABLE);
        }
        if (risk.fulfillmentHold) {
            throw new HttpException(
                `Order ${order.orderId} is on risk hold (${risk.policyDecision}: ${risk.reason ?? 'flagged customer'}). Review the customer in the blacklist before shipping.`,
                HttpStatus.CONFLICT
            );
        }
    }

    /**
     * Rejects the order when the phone or IP has an active HARD_BLOCK blacklist entry.
     *
     * Runs inside the order transaction. A lookup failure propagates (fail closed), so a database
     * hiccup can never let a blocked customer through. The response does not say the customer is
     * blacklisted; the matched entry is logged for staff instead.
     */
    private async assertNotHardBlocked(
        queryRunner: QueryRunner,
        subject: { phone?: string | null; ip?: string | null }
    ): Promise<void> {
        if (!this.blacklistService) {
            this.logger.warn('[Order Create] BlacklistService unavailable; blacklist check skipped.');
            return;
        }
        const hit = await this.blacklistService.findActiveHardBlock(queryRunner.manager, subject);
        if (!hit) return;
        this.logger.warn(
            `[Order Create] Refused: HARD_BLOCK blacklist entry ${hit.id} (${hit.subjectType}) matched this checkout.`
        );
        throw new HttpException(
            {
                statusCode: HttpStatus.FORBIDDEN,
                code: 'ORDER_BLOCKED',
                message: 'We could not place this order. Please contact customer support.',
            },
            HttpStatus.FORBIDDEN
        );
    }

    /**
     * Returns the order already created for this idempotency key, or null when there is none.
     *
     * A replay must carry the same checkout intent (fingerprint). The key is a client-generated
     * random UUID, so knowing it plus the identical cart and address identifies the same checkout,
     * and the guest access token is re-issued so a guest whose first response was lost can still
     * pay for and view the order. Legacy orders without a fingerprint are only replayed to their
     * signed-in owner.
     */
    private async replayIdempotentOrder(
        dto: CreateOrdersDto,
        userId: string | null,
        intentFingerprint: string
    ): Promise<ApiResponse<OrdersInterface> | null> {
        if (!dto.idempotencyKey) return null;

        const existingOrder = await this.repository.findOneByQuery({ idempotencyKey: dto.idempotencyKey });
        if (!existingOrder) return null;

        const storedFingerprint = existingOrder.customerIntentFingerprint;
        const isSameIntent = storedFingerprint
            ? storedFingerprint === intentFingerprint
            : Boolean(userId) && existingOrder.userId === userId;

        if (!isSameIntent) {
            throw new HttpException(
                'Idempotency Conflict: A previous order exists with this idempotency key but with different cart items or details.',
                HttpStatus.CONFLICT
            );
        }

        const responseData = storedFingerprint
            ? { ...existingOrder, guestAccessToken: GuestTokenUtil.generate(existingOrder.orderId, 7) }
            : existingOrder;

        return ResponseUtils.successResponseHandler(
            201,
            'Order already exists for this idempotency key.',
            'data',
            responseData
        );
    }

    async updateOrderStatus(
        id: string,
        dto: UpdateOrderStatusDto,
        adminUser?: any,
        // codSettlementPending: courier delivered a COD parcel; the cash is with the courier,
        // so the order stays unpaid until the COD payout is marked settled on the shipment.
        options?: { codSettlementPending?: boolean }
    ): Promise<ApiResponse<Orders>> {
        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
            const order = await queryRunner.manager.findOne(Orders, {
                where: { id },
                relations: ['orderSummaries', 'user'],
                lock: { mode: 'pessimistic_write' }
            });

            if (!order) {
                throw new HttpException('Order not found!', HttpStatus.NOT_FOUND);
            }

            const currentStatus = order.status;
            const targetStatus = dto.newStatus;

            // 1. Idempotency Early Exit
            if (currentStatus === targetStatus) {
                await queryRunner.rollbackTransaction();
                return ResponseUtils.successResponseHandler(200, 'Order status remains unchanged.', 'data', order);
            }

            // 2. State Machine Validation
            const isValidEnumStatus = Object.values(OrderStatus).includes(targetStatus as OrderStatus);
            if (!isValidEnumStatus) {
                throw new HttpException(
                    `Invalid target status "${targetStatus}".`,
                    HttpStatus.BAD_REQUEST
                );
            }

            const allowedNext = ALLOWED_ORDER_TRANSITIONS[currentStatus];
            if (allowedNext && !allowedNext.includes(targetStatus)) {
                throw new HttpException(
                    `Invalid status transition from "${currentStatus}" to "${targetStatus}".`,
                    HttpStatus.BAD_REQUEST
                );
            }

            // 2b. Shipping guards for a manual move to SHIPPED: the same payment and risk checks as
            // courier booking, so the status dropdown cannot ship an unpaid, under-review or
            // blacklisted order. The courier sync (system actor) already checked before booking.
            if (SHIP_TARGET_STATUSES.has(targetStatus) && isHumanActor(adminUser)) {
                const paymentBlock = shipmentPaymentBlock(order);
                if (paymentBlock) throw new HttpException(paymentBlock, HttpStatus.BAD_REQUEST);
                await this.assertNoRiskHold(order);
            }

            // 3. Stock State Transition (Pessimistic Write Lock in ASC Clustered-PK Order)
            const wasDeducted = DEDUCTED_STATUS_GROUP.has(currentStatus);
            const willBeRestocked = RESTOCKED_STATUS_GROUP.has(targetStatus);

            if (wasDeducted && willBeRestocked) {
                const stockChanges = await releaseOrderStock(queryRunner.manager, order.orderSummaries || []);
                if (this.inventoryEngineService) {
                    const movements = toReleaseMovements(stockChanges, {
                        orderId: order.orderId,
                        reason: dto.rejectionReason || targetStatus,
                        note: `Order ${order.orderId} transition to ${targetStatus} restock`,
                    });
                    for (const movement of movements) {
                        await this.inventoryEngineService.recordMovement(movement, queryRunner.manager);
                    }
                }
                await releaseCouponUsage(queryRunner.manager, order.orderId);
            }

            // Cancelling or rejecting an order that was paid online must give the money back
            if (willBeRestocked && order.paymentStatus === PaymentStatus.PAID && this.paidOrderApplier) {
                await this.paidOrderApplier.queueRefundsForClosedOrder(queryRunner, order, `ORDER_${String(targetStatus).toUpperCase()}_AFTER_PAYMENT`);
            }

            // 4. Update Order Fields
            order.status = targetStatus;

            // An admin moving a pending order forward has confirmed it with the customer (the
            // phone-confirmation fallback), so it must never be expired afterwards.
            if (
                currentStatus === OrderStatus.PENDING &&
                ORDER_FORWARD_STATUSES.has(targetStatus) &&
                order.confirmationStatus === OrderConfirmationStatus.PENDING
            ) {
                order.confirmationStatus = OrderConfirmationStatus.CONFIRMED;
                order.confirmedAt = new Date();
                order.confirmedBy = OrderConfirmationSource.ADMIN;
            }

            if (targetStatus === OrderStatus.REJECTED || (targetStatus as string) === 'Rejected') {
                if (dto.rejectionReason) order.rejectionReason = dto.rejectionReason;
                if (dto.rejectionMessage) order.rejectionMessage = dto.rejectionMessage;
            }

            if (
                (order.paymentMethod || '').toUpperCase() === 'COD' &&
                targetStatus === OrderStatus.DELIVERED &&
                !options?.codSettlementPending
            ) {
                order.paymentStatus = PaymentStatus.PAID;
            }

            const nowIso = new Date().toISOString();
            const history = Array.isArray(order.statusHistory) ? order.statusHistory : [];
            const historyNote = dto.note || (
                targetStatus === OrderStatus.REJECTED || (targetStatus as string) === 'Rejected'
                    ? `Reason: ${dto.rejectionReason || 'Admin decision'}${dto.rejectionMessage ? ` - ${dto.rejectionMessage}` : ''}`
                    : `Status updated to ${targetStatus}`
            );

            history.push({
                status: targetStatus,
                timestamp: nowIso,
                updatedBy: adminUser?.role || 'admin',
                updatedByUserId: adminUser?.id || adminUser?.userId || '',
                note: historyNote
            });
            order.statusHistory = history;

            const updatedOrder = (await queryRunner.manager.save(order)) as Orders;

            await queryRunner.commitTransaction();

            let customerUserId: string | null = updatedOrder.userId || null;
            if (!customerUserId) {
                customerUserId = await this.resolveCustomerUserId(updatedOrder);
                if (customerUserId) {
                    await this.repository.update(updatedOrder.id, { userId: customerUserId }).catch(() => null);
                }
            }

            if (this.socketService) {
                try {
                    const statusPayload = {
                        orderId: updatedOrder.id,
                        rawOrderId: updatedOrder.orderId,
                        status: targetStatus,
                        changedAt: nowIso,
                        note: historyNote
                    };
                    this.socketService.emitToRoom(SOCKET_ROOMS.ADMIN_ROOM, SocketEvent.ORDER_STATUS_UPDATED, statusPayload);
                    if (customerUserId) {
                        this.socketService.emitToRoom(SOCKET_ROOMS.USER(customerUserId), SocketEvent.ORDER_STATUS_UPDATED, statusPayload);
                    }
                } catch (socketErr) {
                    // Socket failure must not block response
                }
            }

            if (this.auditLogService) {
                this.auditLogService.createAsyncLog({
                    actorId: adminUser?.id || adminUser?.userId || null,
                    actorName: adminUser?.name || null,
                    actorEmail: adminUser?.email || null,
                    actorRole: adminUser?.role || 'admin',
                    action: AuditAction.ORDER_STATUS_UPDATED,
                    module: AuditModule.ORDER,
                    targetId: updatedOrder.id,
                    targetType: AuditTargetType.ORDER,
                    status: 'SUCCESS',
                    changes: {
                        type: 'FIELD_DIFF',
                        changedFields: {
                            status: { from: currentStatus, to: targetStatus }
                        }
                    }
                });
            }

            if (this.notificationService && customerUserId) {
                const notifNote = targetStatus === OrderStatus.REJECTED || (targetStatus as string) === 'Rejected'
                    ? `Your order #${updatedOrder.orderId || updatedOrder.id} was rejected. Reason: ${dto.rejectionReason || 'Admin Decision'}${dto.rejectionMessage ? ` (${dto.rejectionMessage})` : ''}`
                    : dto.note || `Order status updated to "${targetStatus}"`;

                await this.notificationService.createOrderNotification(
                    customerUserId,
                    updatedOrder.orderId || updatedOrder.id,
                    targetStatus,
                    notifNote
                );
            }

            // Asynchronous, Non-blocking Order Status Update Email Dispatch
            // 📧 Standard E-Commerce Lifecycle:
            // Suppress redundant email for ORDER_PLACED / PENDING: The initial Order Confirmation email already notified the customer.
            // Status update emails are strictly sent for active fulfillment milestones (Processing, Packaging, Shipped, Delivered, Cancelled, Rejected).
            const isPlacementStatus =
                targetStatus === OrderStatus.ORDER_PLACED ||
                targetStatus === OrderStatus.PENDING ||
                (targetStatus as string) === 'Order Placed' ||
                (targetStatus as string) === 'Pending';

            if (this.emailService && !isPlacementStatus) {
                try {
                    const recipientEmail =
                        updatedOrder.shippingAddress?.email ||
                        (updatedOrder as any).customerEmail ||
                        (updatedOrder as any).email ||
                        updatedOrder.user?.email;

                    if (recipientEmail && typeof recipientEmail === 'string' && recipientEmail.includes('@')) {
                        const customerName =
                            updatedOrder.shippingAddress?.name ||
                            updatedOrder.user?.name ||
                            'Valued Customer';

                        const frontendUrl =
                            this.configService?.get<string>('FRONTEND_PUBLIC_URL') ||
                            process.env.FRONTEND_PUBLIC_URL ||
                            'http://localhost:3000';

                        try {
                            await Promise.race([
                                this.emailService.sendOrderStatusUpdateEmail({
                                    to: recipientEmail.trim(),
                                    orderId: updatedOrder.orderId || updatedOrder.id,
                                    customerName,
                                    status: targetStatus,
                                    previousStatus: currentStatus,
                                    totalAmount: updatedOrder.totalAmount,
                                    paymentMethod: updatedOrder.paymentMethod,
                                    note: historyNote,
                                    courierName: updatedOrder.courierName,
                                    trackingId: updatedOrder.trackingId,
                                    courierTrackingLink: updatedOrder.courierTrackingLink,
                                    shippingAddress: updatedOrder.shippingAddress,
                                    viewOrderUrl: `${frontendUrl}/customer-dashboard?tab=order`
                                }),
                                new Promise((_, reject) => setTimeout(() => reject(new Error('Email dispatch timed out')), 4000))
                            ]);
                        } catch (emailErr: any) {
                            this.logger.warn(`[Order Status Update] Failed to send status update email: ${emailErr?.message}`);
                        }
                    }
                } catch (statusEmailPrepErr: any) {
                    this.logger.warn(`[Order Status Update] Error preparing status update email: ${statusEmailPrepErr?.message}`);
                }
            }

            return ResponseUtils.successResponseHandler(200, 'Order status updated successfully.', 'data', updatedOrder);
        } catch (error: unknown) {
            if (queryRunner.isTransactionActive !== false) {
                try {
                    await queryRunner.rollbackTransaction();
                } catch (rbErr: any) {
                    this.logger.error(`[Order Status Update] Failed to rollback transaction: ${rbErr?.message}`);
                }
            }
            if (error instanceof HttpException) throw error;
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        } finally {
            if (queryRunner.isReleased !== true) {
                try {
                    await queryRunner.release();
                } catch (relErr: any) {
                    this.logger.error(`[Order Status Update] Failed to release query runner: ${relErr?.message}`);
                }
            }
        }
    }

    /**
     * Customer-safe view of each order's live courier shipment (no COD/settlement/internal errors).
     * One query for many orders. Reads the shipments table directly to avoid a module cycle with CourierModule.
     */
    private async getCustomerShipmentSummaries(orderIds: string[]): Promise<Map<string, {
        provider: string;
        status: string;
        statusLabel: string;
        trackingCode: string | null;
        trackingUrl: string | null;
        updatedAt: Date;
    }>> {
        const result = new Map();
        if (!orderIds.length) return result;
        try {
            const shipments = await this.dataSource.getRepository(Shipment).find({
                where: { orderId: In(orderIds), status: Not(ShipmentStatus.CANCELLED) },
                order: { createdAt: 'DESC' }
            });
            for (const shipment of shipments) {
                if (result.has(shipment.orderId) || !shipment.consignmentId) continue;
                result.set(shipment.orderId, {
                    provider: 'Steadfast',
                    status: shipment.status,
                    statusLabel: CUSTOMER_SHIPMENT_LABELS[shipment.status] || 'In transit',
                    trackingCode: shipment.trackingCode,
                    trackingUrl: shipment.trackingUrl,
                    updatedAt: shipment.lastProviderStatusAt || shipment.updatedAt
                });
            }
        } catch (error: any) {
            // Tracking must keep working even if the courier tables are unavailable (e.g. migration not yet run).
            this.logger.warn(`[Order Tracking] Shipment summary unavailable: ${error?.message}`);
        }
        return result;
    }

    async updateCourierInfo(
        id: string,
        dto: UpdateCourierDto
    ): Promise<ApiResponse<Orders>> {
        try {
            const order = await this.repository.findOne(id);
            if (!order) {
                throw new HttpException('Order not found!', HttpStatus.NOT_FOUND);
            }

            order.courierName = dto.courierName;
            order.trackingId = dto.trackingId;
            order.courierTrackingLink = dto.courierTrackingLink || '';

            const updatedOrder = (await this.repository.save(order)) as Orders;

            let customerUserId: string | null = updatedOrder.userId || null;
            if (!customerUserId) {
                customerUserId = await this.resolveCustomerUserId(updatedOrder);
                if (customerUserId) {
                    await this.repository.update(updatedOrder.id, { userId: customerUserId }).catch(() => null);
                }
            }

            if (this.socketService) {
                try {
                    const statusPayload = {
                        orderId: updatedOrder.id,
                        status: updatedOrder.status || 'Shipped',
                        changedAt: new Date().toISOString(),
                        note: `Courier updated: ${dto.courierName} (Tracking ID: ${dto.trackingId})`
                    };
                    this.socketService.emitToRoom(SOCKET_ROOMS.ADMIN_ROOM, SocketEvent.ORDER_STATUS_UPDATED, statusPayload);
                    if (customerUserId) {
                        this.socketService.emitToRoom(SOCKET_ROOMS.USER(customerUserId), SocketEvent.ORDER_STATUS_UPDATED, statusPayload);
                    }
                } catch (socketErr) {}
            }

            if (this.notificationService && customerUserId) {
                await this.notificationService.createOrderNotification(
                    customerUserId,
                    updatedOrder.orderId || updatedOrder.id,
                    updatedOrder.status || 'Shipped',
                    `Courier updated: ${dto.courierName} (Tracking ID: ${dto.trackingId})`
                );
            }

            // Asynchronous, Non-blocking Courier Update Email Dispatch
            if (this.emailService) {
                try {
                    const recipientEmail =
                        updatedOrder.shippingAddress?.email ||
                        (updatedOrder as any).customerEmail ||
                        (updatedOrder as any).email ||
                        updatedOrder.user?.email;

                    if (recipientEmail && typeof recipientEmail === 'string' && recipientEmail.includes('@')) {
                        const customerName =
                            updatedOrder.shippingAddress?.name ||
                            updatedOrder.user?.name ||
                            'Valued Customer';

                        const frontendUrl =
                            this.configService?.get<string>('FRONTEND_PUBLIC_URL') ||
                            process.env.FRONTEND_PUBLIC_URL ||
                            'http://localhost:3000';

                        try {
                            await Promise.race([
                                this.emailService.sendOrderStatusUpdateEmail({
                                    to: recipientEmail.trim(),
                                    orderId: updatedOrder.orderId || updatedOrder.id,
                                    customerName,
                                    status: updatedOrder.status || 'Shipped',
                                    totalAmount: updatedOrder.totalAmount,
                                    paymentMethod: updatedOrder.paymentMethod,
                                    note: `Shipment Tracking Updated: Courier ${dto.courierName} (Tracking ID: ${dto.trackingId})`,
                                    courierName: dto.courierName,
                                    trackingId: dto.trackingId,
                                    courierTrackingLink: dto.courierTrackingLink,
                                    shippingAddress: updatedOrder.shippingAddress,
                                    viewOrderUrl: `${frontendUrl}/customer-dashboard?tab=order`
                                }),
                                new Promise((_, reject) => setTimeout(() => reject(new Error('Email dispatch timed out')), 4000))
                            ]);
                        } catch (emailErr: any) {
                            this.logger.warn(`[Courier Update] Failed to send courier update email: ${emailErr?.message}`);
                        }
                    }
                } catch (courierEmailPrepErr: any) {
                    this.logger.warn(`[Courier Update] Error preparing courier update email: ${courierEmailPrepErr?.message}`);
                }
            }

            return ResponseUtils.successResponseHandler(200, 'Courier information updated successfully.', 'data', updatedOrder);
        } catch (error: unknown) {
            if (error instanceof HttpException) throw error;
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    async findAll(
        dto: OrdersFilterDto
    ): Promise<ApiResponse<{ data: OrdersInterface[]; total: number; page: number; limit: number; pageCount: number }>> {
        try {
            const page = dto.page ? Math.max(1, Number(dto.page)) : 1;
            const limit = dto.limit ? Math.max(1, Number(dto.limit)) : 10;
            const skip = (page - 1) * limit;

            const qb = this.repository.createQueryBuilder('order')
                .leftJoinAndSelect('order.orderSummaries', 'orderSummaries')
                .leftJoinAndSelect('order.user', 'user')
                .leftJoinAndSelect('order.payments', 'payments')
                .where('order.isDeleted = false');

            if (dto.archived === 'only') qb.andWhere('order.archivedAt IS NOT NULL');
            else if (dto.archived !== 'include') qb.andWhere('order.archivedAt IS NULL');

            if (dto.userId) {
                qb.andWhere('order.userId = :userId', { userId: dto.userId });
            }

            if (dto.status) {
                qb.andWhere('order.status = :status', { status: dto.status });
            }

            if (dto.paymentStatus) {
                qb.andWhere('order.paymentStatus = :paymentStatus', { paymentStatus: dto.paymentStatus });
            }

            if (dto.paymentMethod) {
                qb.andWhere('(order.paymentMethod = :paymentMethod OR payments.paymentMethod = :paymentMethod)', {
                    paymentMethod: dto.paymentMethod
                });
            }

            if (dto.trxId) {
                const cleanTrx = dto.trxId.trim();
                qb.andWhere('(payments.bankTranId LIKE :cleanTrx OR payments.tranId LIKE :cleanTrx)', {
                    cleanTrx: `%${cleanTrx}%`
                });
            }

            if (dto.search && dto.search.trim()) {
                const term = `%${dto.search.trim()}%`;
                qb.andWhere(
                    '(order.orderId LIKE :term OR payments.bankTranId LIKE :term OR payments.tranId LIKE :term OR JSON_UNQUOTE(JSON_EXTRACT(order.shippingAddress, "$.phone")) LIKE :term OR JSON_UNQUOTE(JSON_EXTRACT(order.shippingAddress, "$.name")) LIKE :term)',
                    { term }
                );
            }

            if (dto.orderId) {
                const cleanOrderId = dto.orderId.replace(/^#/, '').trim();
                qb.andWhere('order.orderId LIKE :orderId', { orderId: `%${cleanOrderId}%` });
            }

            if (dto.startDate && dto.endDate) {
                qb.andWhere('order.createdAt BETWEEN :startDate AND :endDate', {
                    startDate: new Date(dto.startDate),
                    endDate: new Date(dto.endDate)
                });
            } else if (dto.startDate) {
                qb.andWhere('order.createdAt >= :startDate', { startDate: new Date(dto.startDate) });
            } else if (dto.endDate) {
                qb.andWhere('order.createdAt <= :endDate', { endDate: new Date(dto.endDate) });
            }

            qb.orderBy('order.createdAt', 'DESC')
              .addOrderBy('order.id', 'DESC')
              .skip(skip)
              .take(limit);

            const [orders, total] = await qb.getManyAndCount();
            const pageCount = Math.ceil(total / limit);

            // Risk flags from one indexed lookup on this page's own phones/emails, never the whole
            // blacklist table. A lookup failure only hides the badges; it never fails the list.
            const subjectOf = (order: Orders) => {
                let parsedShipping: any = order.shippingAddress;
                if (typeof parsedShipping === 'string') {
                    try { parsedShipping = JSON.parse(parsedShipping); } catch { parsedShipping = null; }
                }
                return {
                    key: order.id,
                    phone: parsedShipping?.phone || order.user?.phone || null,
                    email: (order.user?.email || parsedShipping?.email || '').trim().toLowerCase() || null,
                };
            };
            let riskFlags = new Map<string, { isBlacklisted: boolean; isSuspicious: boolean }>();
            if (this.blacklistService && orders?.length) {
                try {
                    riskFlags = await this.blacklistService.riskFlagsForSubjects(orders.map(subjectOf));
                } catch (riskErr) {
                    this.logger.warn(`Failed to load order risk flags: ${riskErr instanceof Error ? riskErr.message : riskErr}`);
                }
            }

            const enrichedData = (orders || []).map((order) => {
                const orderSummaries = order.orderSummaries || [];

                const totalCommission = orderSummaries.reduce(
                    (sum, item) => sum + Number(item.commissionAmount ?? 0),
                    0
                );

                const { isBlacklisted, isSuspicious } = riskFlags.get(order.id) ?? { isBlacklisted: false, isSuspicious: false };

                return {
                    ...order,
                    orderSummaries,
                    totalCommission,
                    isBlacklisted,
                    isSuspicious,
                    riskLevel: isBlacklisted ? 'CRITICAL' : isSuspicious ? 'HIGH' : 'LOW',
                    user: order.user ? toSafeUser(order.user) : null
                };
            });

            const payload = {
                data: enrichedData,
                total,
                page,
                limit,
                pageCount
            };

            return ResponseUtils.successResponseHandler(200, 'Data retrieved successfully.', 'data', payload);
        } catch (error: unknown) {
            if (error instanceof HttpException) throw error;
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    async findCustomerOrderList(
        dto: OrdersFilterDto,
        userData: any
    ): Promise<ApiResponse<{ data: OrdersInterface[]; total: number; page: number; limit: number; pageCount: number; statusCounts?: Record<string, number> }>> {
        try {
            const page = dto.page ? Math.max(1, Number(dto.page)) : 1;
            const limit = dto.limit ? Math.max(1, Number(dto.limit)) : 10;
            const skip = (page - 1) * limit;

            const qb = this.repository.createQueryBuilder('order')
                .leftJoinAndSelect('order.orderSummaries', 'orderSummaries')
                .leftJoinAndSelect('order.user', 'user')
                .where('order.isDeleted = false');

            const userId = userData?.id || userData?.userId || userData?.sub;
            if (userId) {
                qb.andWhere('order.userId = :userId', { userId });
            }

            if (dto.status) {
                qb.andWhere('order.status = :status', { status: dto.status });
            }

            if (dto.orderId) {
                const cleanOrderId = dto.orderId.replace(/^#/, '').trim();
                qb.andWhere('order.orderId LIKE :orderId', { orderId: `%${cleanOrderId}%` });
            }

            qb.orderBy('order.createdAt', 'DESC')
              .addOrderBy('order.id', 'DESC')
              .skip(skip)
              .take(limit);

            const [ordersList, total] = await qb.getManyAndCount();
            const pageCount = Math.ceil(total / limit);

            // Compute authoritative status counts across all orders for this customer
            const countsQb = this.repository.createQueryBuilder('order')
                .select('order.status', 'status')
                .addSelect('COUNT(order.id)', 'count')
                .where('order.isDeleted = false');

            if (userId) {
                countsQb.andWhere('order.userId = :userId', { userId });
            }

            const rawCounts = await countsQb.groupBy('order.status').getRawMany();
            const statusCounts: Record<string, number> = {
                All: 0,
                Pending: 0,
                'Order Placed': 0,
                Processing: 0,
                Shipped: 0,
                Delivered: 0,
                Cancelled: 0,
                Rejected: 0
            };

            let sumTotal = 0;
            for (const item of rawCounts) {
                const countNum = Number(item.count) || 0;
                sumTotal += countNum;
                if (item.status) {
                    statusCounts[item.status] = (statusCounts[item.status] || 0) + countNum;
                }
            }
            statusCounts.All = sumTotal;

            // Fix: Collect all productIds across all orders, fetch in one IN query
            const allProductIds = ordersList.flatMap(order =>
                (order.orderSummaries || []).map(s => s.productId).filter(Boolean)
            );

            const allProducts = allProductIds.length > 0
                ? await this.productRepository.findByIds(allProductIds)
                : [];

            const productFileUrlMap = new Map<string, string | null>(
                allProducts.map(p => [p.id, p.fileUrl ?? null])
            );

            const shipmentMap = await this.getCustomerShipmentSummaries(ordersList.map((o) => o.id));

            // Explicit allowlist mapping for customer-facing order responses (prevents leaking future internal columns).
            const enrichedData = ordersList.map((order) => {
                const summariesWithFileUrl = (order.orderSummaries || []).map((summary) => ({
                    id: summary.id,
                    orderId: summary.orderId,
                    productId: summary.productId,
                    productName: summary.productName,
                    productImage: summary.productImage,
                    price: summary.price,
                    quantity: summary.quantity,
                    returnedQuantity: summary.returnedQuantity,
                    size: summary.size,
                    selectedSize: summary.selectedSize,
                    isExchanged: summary.isExchanged,
                    exchangeCount: summary.exchangeCount,
                    originalSize: summary.originalSize,
                    productFileUrl: productFileUrlMap.get(summary.productId) ?? null
                }));

                return {
                    id: order.id,
                    orderId: order.orderId,
                    userId: order.userId,
                    totalAmount: order.totalAmount,
                    currency: order.currency,
                    paymentMethod: order.paymentMethod,
                    shippingAddress: order.shippingAddress,
                    specialNote: order.specialNote,
                    subtotal: order.subtotal,
                    deliveryCharge: order.deliveryCharge,
                    courierName: order.courierName,
                    trackingId: order.trackingId,
                    courierTrackingLink: order.courierTrackingLink,
                    rejectionReason: order.rejectionReason,
                    rejectionMessage: order.rejectionMessage,
                    couponCode: order.couponCode,
                    discountAmount: order.discountAmount,
                    megaDiscountApplied: order.megaDiscountApplied,
                    megaDiscountPercentage: order.megaDiscountPercentage,
                    statusHistory: order.statusHistory,
                    status: order.status,
                    paymentStatus: order.paymentStatus,
                    confirmationStatus: (order as any).confirmationStatus,
                    confirmationDeadline: (order as any).confirmationDeadline,
                    orderPaymentExpiresAt: (order as any).orderPaymentExpiresAt,
                    isExchanged: order.isExchanged,
                    exchangeCount: order.exchangeCount,
                    isDeleted: order.isDeleted,
                    createdAt: order.createdAt,
                    updatedAt: order.updatedAt,
                    orderSummaries: summariesWithFileUrl,
                    shipment: shipmentMap.get(order.id) || null
                };
            });

            const payload = {
                data: enrichedData,
                total,
                page,
                limit,
                pageCount,
                statusCounts
            };

            return ResponseUtils.successResponseHandler(200, 'Data retrieved successfully.', 'data', payload);
        } catch (error: unknown) {
            if (error instanceof HttpException) throw error;
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    /**
     * Public Guest & Customer Order Tracking API.
     * Sanitizes response and requires exact phone number binding to prevent enumeration.
     */
    async trackOrder(orderId: string, phone: string): Promise<ApiResponse<any>> {
        try {
            if (!orderId || !phone) {
                throw new HttpException('Both Order ID and Phone Number are required to track an order.', HttpStatus.BAD_REQUEST);
            }

            const canonicalPhone = normalizeBDPhone(phone);
            const cleanId = (orderId || '').replace(/^#/, '').trim();

            const order = await this.repository.getRepository().findOne({
                where: [
                    { orderId: cleanId, isDeleted: false },
                    { id: cleanId, isDeleted: false }
                ],
                relations: ['orderSummaries']
            });

            if (!order) {
                throw new HttpException('Order not found with provided ID and phone number.', HttpStatus.NOT_FOUND);
            }

            // Compare delivery or verified phone number
            const orderPhoneRaw = order.verifiedPhone || order.shippingAddress?.phone || '';
            let canonicalOrderPhone = '';
            try {
                canonicalOrderPhone = normalizeBDPhone(orderPhoneRaw);
            } catch {
                canonicalOrderPhone = orderPhoneRaw;
            }

            if (canonicalOrderPhone !== canonicalPhone) {
                // Return 404 to prevent phone enumeration
                throw new HttpException('Order not found with provided ID and phone number.', HttpStatus.NOT_FOUND);
            }

            const maskedPhone = `${canonicalPhone.slice(0, 6)}****${canonicalPhone.slice(-2)}`;

            const shipment = (await this.getCustomerShipmentSummaries([order.id])).get(order.id) || null;

            const trackingPayload = {
                shipment,
                orderId: order.orderId,
                status: order.status,
                paymentStatus: order.paymentStatus,
                paymentMethod: order.paymentMethod,
                courierName: order.courierName,
                trackingId: order.trackingId,
                courierTrackingLink: order.courierTrackingLink,
                isPhoneVerified: order.isPhoneVerified,
                phoneMasked: maskedPhone,
                customerName: order.shippingAddress?.name || 'Customer',
                deliveryCity: order.shippingAddress?.city || '',
                statusHistory: order.statusHistory,
                totalAmount: Number(order.totalAmount || 0),
                subtotal: Number(order.subtotal || 0),
                deliveryCharge: Number(order.deliveryCharge || 0),
                discountAmount: Number(order.discountAmount || 0),
                createdAt: order.createdAt,
                items: (order.orderSummaries || []).map((s: any) => ({
                    productName: s.productName || 'Fashion Item',
                    quantity: s.quantity,
                    price: Number(s.price || 0),
                    size: s.size || s.selectedSize || '',
                    featuredImage: s.productImage || ''
                }))
            };

            return ResponseUtils.successResponseHandler(200, 'Order tracking details retrieved successfully.', 'data', trackingPayload);
        } catch (error: any) {
            this.logger.error(`[trackOrder] Error: ${error?.message}`, error?.stack);
            if (error instanceof HttpException) throw error;
            throw new HttpException(error?.message || 'Error tracking order', HttpStatus.INTERNAL_SERVER_ERROR);
        }
    }

    async findOne(id: string, userData?: any, guestToken?: string | null): Promise<ApiResponse<any>> {
        try {
            const cleanId = (id || '').replace(/^#/, '').trim();
            const data = await this.repository.getRepository().findOne({
                where: [
                    { id: cleanId, isDeleted: false },
                    { orderId: cleanId, isDeleted: false }
                ],
                relations: ['orderSummaries', 'user', 'payments']
            });
            // 404 for both "missing" and "not yours", so order IDs cannot be enumerated
            const access = data ? resolveOrderAccess(data, userData, guestToken) : null;
            if (!data || !access) {
                throw new HttpException('Order not found.', HttpStatus.NOT_FOUND);
            }

            if (access !== 'admin') {
                return ResponseUtils.successResponseHandler(200, 'Data retrieved successfully.', 'data', toCustomerOrderView(data));
            }

            // Enrich summaries with calculated line item profit
            const enrichedSummaries = (data.orderSummaries || []).map((item) => {
                const unitCost = Number(item.unitCostPrice || 0);
                const itemQty = Number(item.quantity || 1);
                const itemPrice = Number(item.price || 0);
                const itemSubtotal = Number((itemPrice * itemQty).toFixed(2));
                const totalCost = Number(item.totalCost || (unitCost * itemQty).toFixed(2));
                const profit = unitCost > 0 ? Number((itemSubtotal - totalCost).toFixed(2)) : null;

                return {
                    ...item,
                    unitCostPrice: unitCost,
                    totalCost,
                    subtotal: itemSubtotal,
                    profit
                };
            });

            let riskEvaluation: {
                riskScore: number;
                riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
                policyDecision: 'ALLOW' | 'MANUAL_REVIEW' | 'HARD_BLOCK';
                fulfillmentHold: boolean;
                riskReviewStatus: 'NOT_REQUIRED' | 'PENDING_REVIEW' | 'HARD_BLOCKED';
                isBlacklisted: boolean;
                isSuspicious: boolean;
                reason?: string;
            } = {
                riskScore: 0,
                riskLevel: 'LOW',
                policyDecision: 'ALLOW',
                fulfillmentHold: false,
                riskReviewStatus: 'NOT_REQUIRED',
                isBlacklisted: false,
                isSuspicious: false,
                reason: undefined
            };

            if (this.blacklistService) {
                try {
                    let parsedShipping = data.shippingAddress;
                    if (typeof parsedShipping === 'string') {
                        try { parsedShipping = JSON.parse(parsedShipping); } catch {}
                    }
                    const phone = parsedShipping?.phone || data.user?.phone || '';
                    const email = data.user?.email || parsedShipping?.email || '';
                    const ipAddress = (data as any).ipAddress || '';

                    riskEvaluation = await this.blacklistService.evaluateRiskForCustomer({
                        phone,
                        email,
                        ipAddress
                    });
                } catch (riskErr) {
                    this.logger.warn(`Failed to evaluate customer risk for order ${cleanId}: ${riskErr instanceof Error ? riskErr.message : riskErr}`);
                }
            }

            const enrichedData = {
                ...data,
                orderSummaries: enrichedSummaries,
                riskScore: riskEvaluation.riskScore,
                riskLevel: riskEvaluation.riskLevel,
                policyDecision: riskEvaluation.policyDecision,
                fulfillmentHold: riskEvaluation.fulfillmentHold,
                riskReviewStatus: riskEvaluation.riskReviewStatus,
                isBlacklisted: riskEvaluation.isBlacklisted,
                isSuspicious: riskEvaluation.isSuspicious,
                riskReason: riskEvaluation.reason
            };

            return ResponseUtils.successResponseHandler(200, 'Data retrieved successfully.', 'data', enrichedData);
        } catch (error: unknown) {
            if (error instanceof HttpException) throw error;
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    async update(id: string, dto: UpdateOrdersDto): Promise<ApiResponse<Orders>> {
        try {
            const output = await this.repository.findOne(id);
            if (!output) {
                throw new HttpException('Data does not exist!', HttpStatus.NOT_FOUND);
            }

            const response = await this.repository.update(id, dto as any);
            if (!response) {
                throw new HttpException('Something went wrong! Please try again.', HttpStatus.INTERNAL_SERVER_ERROR);
            }

            return ResponseUtils.successResponseHandler(200, 'Data updated successfully.', 'data', response);
        } catch (error: unknown) {
            if (error instanceof HttpException) throw error;
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    /**
     * Cancels an order. One entry point for admins and customers; it picks the safe path:
     *
     * - Unpaid order: the shared unpaid-order cancellation, which first asks the gateways
     *   whether the customer was charged, then returns stock and coupon usage atomically.
     *   Customers may do this only while the order is Pending; admins also from Order Placed
     *   and Processing.
     * - Paid order (admins only): the status transition to Cancelled, which returns stock and
     *   queues the refund.
     *
     * Idempotent: cancelling a cancelled order returns it unchanged. Access is the same as
     * viewing the order (admin, owner, or guest with the order's signed token); a stranger gets
     * 404 so order numbers cannot be probed.
     */
    async cancelOrder(
        idOrNumber: string,
        requester: { id?: string; role?: string; name?: string; email?: string } | null | undefined,
        guestToken: string | null | undefined,
        reason?: string
    ): Promise<ApiResponse<{ id: string; orderId: string; status: OrderStatus; paymentStatus: PaymentStatus }>> {
        if (!this.unpaidCancellation) {
            throw new HttpException('Order cancellation is not available.', HttpStatus.SERVICE_UNAVAILABLE);
        }
        const cleanId = (idOrNumber || '').replace(/^#/, '').trim();
        const order = await this.repository.getRepository().findOne({
            where: [
                { id: cleanId, isDeleted: false },
                { orderId: cleanId, isDeleted: false }
            ],
            relations: ['payments']
        });
        const access = order ? resolveOrderAccess(order, requester as any, guestToken) : null;
        if (!order || !access) throw new HttpException('Order not found.', HttpStatus.NOT_FOUND);

        const isAdmin = access === 'admin';
        if (isAdmin && requester?.id && this.adminPermissionService) {
            // This route is public (guests cancel with their token), so the permission guard
            // does not run for it; admins are checked here instead.
            await this.adminPermissionService.assertPermission(requester.id, 'orders:update');
        }

        const view = (o: Orders) => ({ id: o.id, orderId: o.orderId, status: o.status, paymentStatus: o.paymentStatus });
        if (order.status === OrderStatus.CANCELLED) {
            return ResponseUtils.successResponseHandler(200, 'Order is already cancelled.', 'data', view(order));
        }

        const cleanReason = (reason || '').trim();
        const actorLabel = isAdmin ? 'admin' : 'customer';
        const note = cleanReason ? `Cancelled by ${actorLabel}: ${cleanReason}` : `Cancelled by ${actorLabel}.`;
        const payments = order.payments || [];
        const allowedStatuses = isAdmin
            ? [OrderStatus.PENDING, OrderStatus.ORDER_PLACED, OrderStatus.PROCESSING]
            : [OrderStatus.PENDING];

        const unpaidBlocker = this.unpaidCancellation.unpaidCancellationBlocker(order, payments, allowedStatuses);
        if (unpaidBlocker) {
            if (isAdmin && order.paymentStatus === PaymentStatus.PAID) {
                // Paid: the regular transition returns stock and queues the refund
                const res = await this.updateOrderStatus(order.id, { newStatus: OrderStatus.CANCELLED, note } as UpdateOrderStatusDto, requester);
                return ResponseUtils.successResponseHandler(200, 'Order cancelled. The refund has been queued.', 'data', view(res.data as Orders));
            }
            throw new HttpException(
                isAdmin
                    ? unpaidBlocker
                    : 'This order can no longer be cancelled online. Please contact support.',
                HttpStatus.CONFLICT
            );
        }

        const result = await this.unpaidCancellation.cancel(order, {
            actor: isAdmin ? 'admin' : 'customer',
            actorId: requester?.id || null,
            allowedStatuses,
            paymentAttemptStatus: PaymentAttemptStatus.CANCELLED,
            ledgerReason: isAdmin ? 'ADMIN_CANCELLED' : 'CUSTOMER_CANCELLED',
            note
        });

        if (result.outcome === 'recovered_payment') {
            throw new HttpException(
                'A payment for this order was just confirmed, so it was not cancelled. ' +
                    (isAdmin ? 'Cancel it again to cancel and refund it.' : 'Please contact support to cancel a paid order.'),
                HttpStatus.CONFLICT
            );
        }
        if (result.outcome === 'postponed') {
            throw new HttpException(
                'We are still confirming a payment for this order with the payment gateway. Please try again in a few minutes.',
                HttpStatus.CONFLICT
            );
        }
        if (result.outcome === 'skipped') {
            throw new HttpException(isAdmin ? result.reason : 'This order can no longer be cancelled online. Please contact support.', HttpStatus.CONFLICT);
        }

        const cancelled = result.order;
        this.afterOrderLifecycleChange(cancelled, {
            action: AuditAction.ORDER_CANCELLED,
            actor: requester,
            actorRole: actorLabel,
            note,
            changes: { status: { from: order.status, to: OrderStatus.CANCELLED } }
        });
        return ResponseUtils.successResponseHandler(200, 'Order cancelled.', 'data', view(cancelled));
    }

    /**
     * Confirms a placed order within its 48-hour window, so it is not expired.
     *
     * - Customer (owner, or guest with the order's signed token, e.g. from the email link):
     *   COD orders only; an online order is confirmed by paying it.
     * - Admin (orders:update): after confirming with the customer by phone.
     *
     * Idempotent. Decided under the order's row lock, so it cannot interleave with the expiry
     * worker: whichever commits first wins, and a confirmation after the deadline is refused.
     */
    async confirmOrder(
        idOrNumber: string,
        requester: { id?: string; role?: string; name?: string; email?: string } | null | undefined,
        guestToken: string | null | undefined
    ): Promise<ApiResponse<{ id: string; orderId: string; confirmationStatus: OrderConfirmationStatus | null; confirmedAt: Date | null }>> {
        const cleanId = (idOrNumber || '').replace(/^#/, '').trim();
        const found = await this.repository.getRepository().findOne({
            where: [
                { id: cleanId, isDeleted: false },
                { orderId: cleanId, isDeleted: false }
            ]
        });
        const access = found ? resolveOrderAccess(found, requester as any, guestToken) : null;
        if (!found || !access) throw new HttpException('Order not found.', HttpStatus.NOT_FOUND);

        const isAdmin = access === 'admin';
        if (isAdmin && requester?.id && this.adminPermissionService) {
            await this.adminPermissionService.assertPermission(requester.id, 'orders:update');
        }
        const isCod = !found.paymentMethod || ['COD', 'CASH_ON_DELIVERY'].includes(found.paymentMethod.toUpperCase());
        const view = (o: Orders) => ({ id: o.id, orderId: o.orderId, confirmationStatus: o.confirmationStatus, confirmedAt: o.confirmedAt });

        const confirmed = await this.dataSource.transaction(async (manager) => {
            const order = await manager.findOne(Orders, { where: { id: found.id }, lock: { mode: 'pessimistic_write' } });
            if (!order) throw new HttpException('Order not found.', HttpStatus.NOT_FOUND);

            if (order.confirmationStatus === OrderConfirmationStatus.CONFIRMED) return { order, changed: false };
            if (order.confirmationStatus === OrderConfirmationStatus.EXPIRED || order.status === OrderStatus.CANCELLED) {
                throw new HttpException(
                    'This order was not confirmed within 48 hours and has expired. Please place a new order.',
                    HttpStatus.CONFLICT
                );
            }
            if (order.status !== OrderStatus.PENDING || order.confirmationStatus !== OrderConfirmationStatus.PENDING) {
                // Already in fulfilment (or from before confirmations): nothing to confirm
                return { order, changed: false };
            }
            if (order.confirmationDeadline && order.confirmationDeadline.getTime() <= Date.now()) {
                throw new HttpException(
                    'The 48-hour confirmation window has passed. Please place a new order.',
                    HttpStatus.CONFLICT
                );
            }
            if (!isCod && order.paymentStatus !== PaymentStatus.PAID) {
                throw new HttpException(
                    'Online orders are confirmed by completing the payment. Please complete the payment.',
                    HttpStatus.CONFLICT
                );
            }

            const by = isAdmin ? OrderConfirmationSource.ADMIN : OrderConfirmationSource.CUSTOMER;
            order.confirmationStatus = OrderConfirmationStatus.CONFIRMED;
            order.confirmedAt = new Date();
            order.confirmedBy = by;
            order.statusHistory = [
                ...(order.statusHistory || []),
                {
                    status: order.status,
                    timestamp: order.confirmedAt.toISOString(),
                    updatedBy: by,
                    updatedByUserId: requester?.id || '',
                    note: isAdmin ? 'Order confirmed with the customer by admin.' : 'Order confirmed by the customer.'
                }
            ];
            return { order: await manager.save(order), changed: true };
        });

        if (!confirmed.changed) {
            return ResponseUtils.successResponseHandler(200, 'Order is already confirmed.', 'data', view(confirmed.order));
        }
        this.afterOrderLifecycleChange(confirmed.order, {
            action: AuditAction.ORDER_CONFIRMED,
            actor: requester,
            actorRole: isAdmin ? 'admin' : 'customer',
            note: isAdmin ? 'Order confirmed with the customer by admin.' : 'Order confirmed by the customer.',
            changes: { confirmationStatus: { from: OrderConfirmationStatus.PENDING, to: OrderConfirmationStatus.CONFIRMED } }
        });
        return ResponseUtils.successResponseHandler(200, 'Order confirmed. Thank you!', 'data', view(confirmed.order));
    }

    /**
     * Hides a finished order from the default admin list. Orders are financial records and are
     * never deleted; archiving changes no stock, coupon or payment state.
     */
    async archiveOrder(id: string, admin: any): Promise<ApiResponse<{ id: string; archivedAt: Date | null }>> {
        return this.setArchived(id, admin, true);
    }

    async unarchiveOrder(id: string, admin: any): Promise<ApiResponse<{ id: string; archivedAt: Date | null }>> {
        return this.setArchived(id, admin, false);
    }

    private async setArchived(id: string, admin: any, archive: boolean): Promise<ApiResponse<{ id: string; archivedAt: Date | null }>> {
        const repo = this.repository.getRepository();
        const order = await repo.findOne({ where: { id, isDeleted: false } });
        if (!order) throw new HttpException('Order not found.', HttpStatus.NOT_FOUND);

        if (archive) {
            if (!ARCHIVABLE_ORDER_STATUSES.has(order.status)) {
                throw new HttpException(
                    `Only finished orders can be archived. This order is "${order.status}"; cancel or complete it first.`,
                    HttpStatus.CONFLICT
                );
            }
            if (order.paymentStatus === PaymentStatus.REVIEW_REQUIRED) {
                throw new HttpException('Resolve the payment review before archiving this order.', HttpStatus.CONFLICT);
            }
        }
        if (Boolean(order.archivedAt) === archive) {
            return ResponseUtils.successResponseHandler(200, archive ? 'Order is already archived.' : 'Order is not archived.', 'data', { id: order.id, archivedAt: order.archivedAt });
        }

        const archivedAt = archive ? new Date() : null;
        await repo.update(order.id, { archivedAt });
        this.afterOrderLifecycleChange({ ...order, archivedAt } as Orders, {
            action: archive ? AuditAction.ORDER_ARCHIVED : AuditAction.ORDER_UNARCHIVED,
            actor: admin,
            actorRole: 'admin',
            note: archive ? 'Order archived.' : 'Order restored from archive.',
            changes: { archivedAt: { from: order.archivedAt ?? null, to: archivedAt } },
            notifyCustomer: false
        });
        return ResponseUtils.successResponseHandler(200, archive ? 'Order archived.' : 'Order restored from archive.', 'data', { id: order.id, archivedAt });
    }

    /** Socket fan-out and audit for lifecycle changes made outside updateOrderStatus. Never throws. */
    private afterOrderLifecycleChange(
        order: Orders,
        opts: {
            action: AuditAction;
            actor: any;
            actorRole: string;
            note: string;
            changes: Record<string, { from: unknown; to: unknown }>;
            notifyCustomer?: boolean;
        }
    ): void {
        try {
            if (this.socketService) {
                const payload = {
                    orderId: order.id,
                    rawOrderId: order.orderId,
                    status: order.status,
                    changedAt: new Date().toISOString(),
                    note: opts.note
                };
                this.socketService.emitToRoom(SOCKET_ROOMS.ADMIN_ROOM, SocketEvent.ORDER_STATUS_UPDATED, payload);
                if (opts.notifyCustomer !== false && order.userId) {
                    this.socketService.emitToRoom(SOCKET_ROOMS.USER(order.userId), SocketEvent.ORDER_STATUS_UPDATED, payload);
                }
            }
            this.auditLogService?.createAsyncLog({
                actorId: opts.actor?.id || null,
                actorName: opts.actor?.name || null,
                actorEmail: opts.actor?.email || null,
                actorRole: opts.actorRole,
                action: opts.action,
                module: AuditModule.ORDER,
                targetId: order.id,
                targetType: AuditTargetType.ORDER,
                status: 'SUCCESS',
                changes: { type: 'FIELD_DIFF', changedFields: opts.changes }
            });
        } catch (err: any) {
            this.logger?.warn?.(`[Order ${order.orderId}] post-change notifications failed: ${err?.message}`);
        }
    }

    /**
     * Strictly Read-Only & Mutation-Free Cart Recovery Payload Generator.
     * Enforces dual authorization (User Ownership OR Cryptographically Signed Guest Token).
     * Re-synchronizes order items against the live product catalog and available stock.
     */
    async generateCartRestorePayload(
        orderId: string,
        requestUser?: any,
        guestToken?: string
    ): Promise<ApiResponse<any>> {
        const cleanId = (orderId || '').replace(/^#/, '').trim();
        const order = await this.repository.getRepository().findOne({
            where: [
                { id: cleanId, isDeleted: false },
                { orderId: cleanId, isDeleted: false }
            ],
            relations: ['orderSummaries', 'payments']
        });

        // 🛡️ Unauthorized or Non-Existent: Always return 404 to prevent order enumeration
        if (!order) {
            throw new HttpException('Order not found.', HttpStatus.NOT_FOUND);
        }

        // Only the owner or the holder of the order's guest token may restore it
        const access = resolveOrderAccess(order, requestUser, guestToken);
        if (access !== 'owner' && access !== 'guest') {
            throw new HttpException('Order not found.', HttpStatus.NOT_FOUND);
        }

        // Order Lifecycle Policy: Finalized orders cannot be modified
        if (
            order.status === OrderStatus.COMPLETED ||
            order.status === OrderStatus.DELIVERED ||
            order.paymentStatus === PaymentStatus.PAID
        ) {
            throw new HttpException('This order has already been finalized and cannot be modified.', HttpStatus.BAD_REQUEST);
        }

        // Active Payment Session Policy
        const existingPayments = order.payments || [];
        const now = Date.now();
        const activeAttempt = existingPayments.find(
            (p) =>
                (p.status === PaymentAttemptStatus.PENDING || p.status === PaymentAttemptStatus.PROCESSING) &&
                p.sessionExpiresAt &&
                new Date(p.sessionExpiresAt).getTime() > now
        );

        if (activeAttempt) {
            throw new HttpException(
                'A payment session is currently in progress for this order. Please complete payment or wait for the session to expire before modifying items.',
                HttpStatus.BAD_REQUEST
            );
        }

        // Read immutable order summaries
        const summaries = order.orderSummaries || [];
        if (summaries.length === 0) {
            throw new HttpException('Order contains no items.', HttpStatus.BAD_REQUEST);
        }

        const productRepo = this.dataSource.getRepository(Product);
        const productIds = Array.from(new Set(summaries.map((s) => s.productId).filter(Boolean)));

        const liveProducts = await productRepo.find({
            where: { id: In(productIds), isDeleted: false }
        });
        const productMap = new Map<string, Product>();
        for (const p of liveProducts) {
            productMap.set(p.id, p);
        }

        let megaDiscountRecord: MegaDiscount | null = null;
        try {
            megaDiscountRecord = await this.dataSource.getRepository(MegaDiscount).findOne({
                where: { id: SINGLETON_MEGA_DISCOUNT_ID }
            });
        } catch (err) {
            this.logger.error(`Mega discount lookup failed during pricing: ${err instanceof Error ? err.message : String(err)}`);
            throw new HttpException(
                'Pricing is temporarily unavailable. Please try again.',
                HttpStatus.SERVICE_UNAVAILABLE
            );
        }

        const sanitizedItems: any[] = [];
        const droppedItems: any[] = [];
        const adjustedItems: any[] = [];
        let priceChanged = false;
        let stockAdjusted = false;

        for (const item of summaries) {
            const product = productMap.get(item.productId);
            if (!product || !product.status) {
                droppedItems.push({
                    productId: item.productId,
                    productName: item.productName || 'Product',
                    reason: 'Product is no longer available in the catalog.'
                });
                continue;
            }

            // Live pricing engine resolution
            const liveUnitPrice = ProductPricingResolver.resolveUnitPrice({
                price: Number(product.price) || 0,
                discountType: product.discountType,
                discountAmount: Number(product.discountAmount) || 0
            }, megaDiscountRecord);

            const originalUnitPrice = Number(item.price) || 0;
            if (Math.abs(liveUnitPrice - originalUnitPrice) > 0.01) {
                priceChanged = true;
            }

            // Live variant and total stock determination
            const requestedQty = Math.max(1, Number(item.quantity) || 1);
            const selectedSize = (item.size || (item as any).selectedSize || '').trim();

            let availableStock = 0;
            if (selectedSize && product.sizeStock && typeof product.sizeStock === 'object') {
                availableStock = Number(product.sizeStock[selectedSize]) || 0;
            } else {
                availableStock = Number(product.quantity) || 0;
            }

            if (availableStock <= 0) {
                droppedItems.push({
                    productId: product.id,
                    productName: product.name,
                    size: selectedSize || undefined,
                    reason: 'Variant is completely out of stock.'
                });
                continue;
            }

            let effectiveQty = requestedQty;
            if (requestedQty > availableStock) {
                effectiveQty = availableStock;
                stockAdjusted = true;
                adjustedItems.push({
                    productId: product.id,
                    productName: product.name,
                    size: selectedSize || undefined,
                    requestedQty,
                    adjustedQty: effectiveQty
                });
            }

            sanitizedItems.push({
                id: product.id,
                name: product.name,
                slug: product.slug,
                featuredImage: product.featuredImage || item.productImage || '',
                price: liveUnitPrice,
                quantity: effectiveQty,
                selectedSize: selectedSize || undefined,
                availableStock,
                sku: product.sku || undefined
            });
        }

        return ResponseUtils.successResponseHandler(
            200,
            'Cart restore payload generated successfully.',
            'data',
            {
                orderId: order.orderId,
                items: sanitizedItems,
                priceChanged,
                stockAdjusted,
                droppedItems,
                adjustedItems
            }
        );
    }
}
