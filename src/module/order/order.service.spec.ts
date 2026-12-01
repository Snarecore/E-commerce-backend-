jest.mock('firebase-admin/auth', () => ({
    getAuth: jest.fn(() => ({
        verifyIdToken: jest.fn()
    }))
}));
jest.mock('firebase-admin/app', () => ({
    initializeApp: jest.fn(),
    getApps: jest.fn(() => []),
    cert: jest.fn()
}));

import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { OrdersService } from './order.service';
import { OrdersRepository } from './order.repository';
import { OrderSummaryRepository } from '../order-summary/order-summary.repository';
import { ProductRepository } from '../inventory/product/product.repository';
import { UniqueCodeGeneratorService } from '../unique-code-generator/unique-code-generator.service';
import { DataSource } from 'typeorm';
import { OrderStatus, PaymentStatus } from '../../enums/order-status.enum';
import { HttpException } from '@nestjs/common';
import { MegaDiscount } from '../setting/mega-discount/entities/mega-discount.entity';
import { Orders } from './entity/order.entity';
import { Product } from '../inventory/product/entities/product.entity';
import { GuestTokenUtil } from './utils/guest-token.util';

describe('OrdersService', () => {
    let service: OrdersService;
    let repositoryMock: any;
    let uniqueCodeGeneratorServiceMock: any;
    let queryRunnerMock: any;

    beforeEach(async () => {
        repositoryMock = {
            findOneByQuery: jest.fn(),
            findOne: jest.fn(),
            findOneWithRelations: jest.fn(),
            save: jest.fn((entity) => Promise.resolve({ id: 'order-uuid-1', ...entity })),
            create: jest.fn((data) => data)
        };

        uniqueCodeGeneratorServiceMock = {
            getUniqueOrderId: jest.fn().mockResolvedValue('BB123456')
        };

        queryRunnerMock = {
            connect: jest.fn().mockResolvedValue(undefined),
            startTransaction: jest.fn().mockResolvedValue(undefined),
            commitTransaction: jest.fn().mockResolvedValue(undefined),
            rollbackTransaction: jest.fn().mockResolvedValue(undefined),
            release: jest.fn().mockResolvedValue(undefined),
            manager: {
                find: jest.fn().mockImplementation((entityClass) => {
                    return Promise.resolve([]);
                }),
                findOne: jest.fn().mockImplementation(async (entityClass, options) => {
                    if (entityClass === Product || options?.where?.id) {
                        const targetId = options?.where?.id;
                        const products = await queryRunnerMock.manager.find(Product);
                        if (Array.isArray(products) && products.length > 0) {
                            const match = products.find((p: any) => p.id === targetId);
                            if (match) return match;
                        }
                    }
                    return null;
                }),
                create: jest.fn((entityClass, data) => data),
                save: jest.fn((data) => Promise.resolve({ id: 'saved-id-1', ...data })),
                update: jest.fn().mockResolvedValue({ affected: 1 }),
                createQueryBuilder: jest.fn().mockReturnValue({
                    update: jest.fn().mockReturnThis(),
                    set: jest.fn().mockReturnThis(),
                    where: jest.fn().mockReturnThis(),
                    execute: jest.fn().mockResolvedValue({ affected: 1 })
                })
            }
        };

        const dataSourceMock = {
            createQueryRunner: jest.fn().mockReturnValue(queryRunnerMock)
        };

        const module: TestingModule = await Test.createTestingModule({
            providers: [
                OrdersService,
                { provide: DataSource, useValue: dataSourceMock },
                { provide: UniqueCodeGeneratorService, useValue: uniqueCodeGeneratorServiceMock },
                { provide: OrdersRepository, useValue: repositoryMock },
                { provide: OrderSummaryRepository, useValue: {} },
                { provide: ProductRepository, useValue: {} },
                {
                    provide: ConfigService,
                    useValue: {
                        get: jest.fn().mockImplementation((key: string) => {
                            if (key === 'REQUIRE_CHECKOUT_OTP') return 'false';
                            return undefined;
                        })
                    }
                }
            ]
        }).compile();

        service = module.get<OrdersService>(OrdersService);

        // Mock Stripe retrieve
        (service as any).stripe = {
            paymentIntents: {
                retrieve: jest.fn()
            },
            checkout: {
                sessions: {
                    retrieve: jest.fn()
                }
            }
        };
    });

    it('TEST 1: COD order creation should bypass Stripe and set paymentStatus to Pending', async () => {
        const product = {
            id: 'product-1',
            name: 'Test T-Shirt',
            price: 500,
            status: true,
            isApprove: true,
            quantity: 10,
            discountType: 'NONE',
            discountAmount: 0,
            vendorId: 'vendor-1'
        };

        queryRunnerMock.manager.find.mockResolvedValue([product]);

        const dto = {
            paymentMethod: 'COD',
            items: [{ productId: 'product-1', quantity: 2 }],
            shippingAddress: { city: 'Dhaka', name: 'Karim', phone: '01700000000', address: 'Banani' }
        };

        const result = await service.create(dto as any, 'user-1');
        const data = result.data as any;

        expect(result.statusCode).toBe(201);
        expect(data.paymentMethod).toBe('COD');
        expect(data.paymentStatus).toBe(PaymentStatus.PENDING);
        expect(data.subtotal).toBe(1000); // 500 * 2
        expect(data.deliveryCharge).toBe(60); // Inside Dhaka
        expect(data.totalAmount).toBe(1060);
        expect(queryRunnerMock.commitTransaction).toHaveBeenCalled();
        expect(queryRunnerMock.release).toHaveBeenCalled();
    });

    it('TEST 2: Client-supplied gateway IDs are rejected; payments start only after the order exists', async () => {
        for (const paymentIntentId of ['pi_success_123', 'pi_real123_secret_abc', 'cs_test_session_123']) {
            const dto = {
                paymentMethod: 'Online',
                paymentIntentId,
                items: [{ productId: 'product-1', quantity: 1 }]
            };

            await expect(service.create(dto as any, 'user-1')).rejects.toThrow('Unsupported payment flow');
        }
        expect(queryRunnerMock.startTransaction).not.toHaveBeenCalled();
        expect((service as any).stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
        expect((service as any).stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
    });

    it('TEST 3: Order currency always comes from the store config, never from the client', async () => {
        queryRunnerMock.manager.find.mockResolvedValue([
            { id: 'product-1', name: 'Tee', price: 500, status: true, isApprove: true, quantity: 10, discountType: 'NONE', discountAmount: 0, vendorId: 'vendor-1' }
        ]);

        const dto = {
            paymentMethod: 'COD',
            currency: 'usd',
            items: [{ productId: 'product-1', quantity: 1 }],
            shippingAddress: { city: 'Dhaka', name: 'Karim', phone: '01700000000', address: 'Banani' }
        };

        const result = await service.create(dto as any, 'user-1');
        expect((result.data as any).currency).toBe('BDT');
    });

    it('TEST 4: COD Delivered automatically updates paymentStatus to Paid via strict state transition', async () => {
        const existingOrder = {
            id: 'order-1',
            paymentMethod: 'COD',
            paymentStatus: PaymentStatus.PENDING,
            status: OrderStatus.SHIPPED,
            statusHistory: [],
            orderSummaries: []
        };

        queryRunnerMock.manager.findOne.mockResolvedValue(existingOrder);

        const result = await service.updateOrderStatus('order-1', {
            newStatus: OrderStatus.DELIVERED,
            note: 'Package handed over to customer'
        });
        const data = result.data as any;

        expect(data.status).toBe(OrderStatus.DELIVERED);
        expect(data.paymentStatus).toBe(PaymentStatus.PAID);
        expect(data.statusHistory.length).toBe(1);
        expect(data.statusHistory[0].status).toBe(OrderStatus.DELIVERED);
        expect(queryRunnerMock.commitTransaction).toHaveBeenCalled();
    });

    it('TEST 5: Duplicate request with idempotencyKey returns existing order', async () => {
        const existingOrder = { id: 'order-idempotent-1', userId: 'user-1', idempotencyKey: 'key-123-abcdef-ghij' };
        repositoryMock.findOneByQuery.mockResolvedValue(existingOrder);

        const dto = { idempotencyKey: 'key-123-abcdef-ghij', paymentMethod: 'COD', items: [{ productId: 'p1', quantity: 1 }] };

        const result = await service.create(dto as any, 'user-1');

        expect(result.data).toEqual(existingOrder);
        expect(queryRunnerMock.startTransaction).not.toHaveBeenCalled();
    });

    describe('idempotent replay', () => {
        const guestDto = {
            idempotencyKey: '9b2f4c1e-0d7a-4a8b-9c3e-5f6a7b8c9d0e',
            paymentMethod: 'SSLCOMMERZ',
            items: [{ productId: 'p1', quantity: 2, size: 'M' }],
            shippingAddress: { address: 'House 1', city: 'Dhaka', phone: '01712345678' }
        };
        const fingerprintOf = (dto: any, userId: string | null) =>
            (service as any).buildCustomerIntentFingerprint(dto, userId);

        it('replays a guest order with the same intent and re-issues its guest access token', async () => {
            const existingOrder = {
                id: 'o-1',
                orderId: 'BB100001',
                userId: null,
                idempotencyKey: guestDto.idempotencyKey,
                customerIntentFingerprint: fingerprintOf(guestDto, null)
            };
            repositoryMock.findOneByQuery.mockResolvedValue(existingOrder);

            const result = await service.create(guestDto as any, null);
            const data = result.data as any;

            expect(data.id).toBe('o-1');
            expect(GuestTokenUtil.verify(data.guestAccessToken, 'BB100001')).toBe(true);
            expect(queryRunnerMock.startTransaction).not.toHaveBeenCalled();
        });

        it('rejects a replay whose cart or address differs with 409', async () => {
            repositoryMock.findOneByQuery.mockResolvedValue({
                id: 'o-1',
                orderId: 'BB100001',
                idempotencyKey: guestDto.idempotencyKey,
                customerIntentFingerprint: fingerprintOf({ ...guestDto, items: [{ productId: 'p1', quantity: 5, size: 'M' }] }, null)
            });

            await expect(service.create(guestDto as any, null)).rejects.toMatchObject({ status: 409 });
            expect(queryRunnerMock.startTransaction).not.toHaveBeenCalled();
        });

        it('never hands a legacy order without a fingerprint to someone other than its owner', async () => {
            repositoryMock.findOneByQuery.mockResolvedValue({
                id: 'o-legacy',
                orderId: 'BB100002',
                userId: 'owner-1',
                idempotencyKey: guestDto.idempotencyKey,
                customerIntentFingerprint: null
            });

            await expect(service.create(guestDto as any, null)).rejects.toMatchObject({ status: 409 });
            await expect(service.create(guestDto as any, 'someone-else')).rejects.toMatchObject({ status: 409 });
        });

        it('answers the losing request of a concurrent double-submit with the winning order instead of a 500', async () => {
            const dto = {
                idempotencyKey: '1c9e7f2a-3b4d-4e5f-8a6b-7c8d9e0f1a2b',
                paymentMethod: 'COD',
                items: [{ productId: 'product-race', quantity: 1 }]
            };
            const winner = {
                id: 'o-winner',
                orderId: 'BB100003',
                userId: 'user-1',
                idempotencyKey: dto.idempotencyKey,
                customerIntentFingerprint: fingerprintOf(dto, 'user-1')
            };
            // First lookup: nothing yet. The insert then loses the race on the unique index.
            repositoryMock.findOneByQuery.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
            queryRunnerMock.manager.findOne.mockImplementation(async () => {
                const dupErr: any = new Error("Duplicate entry for key 'UQ_orders_idempotencyKey'");
                dupErr.errno = 1062;
                dupErr.code = 'ER_DUP_ENTRY';
                throw dupErr;
            });

            const result = await service.create(dto as any, 'user-1');

            expect((result.data as any).id).toBe('o-winner');
            expect(queryRunnerMock.rollbackTransaction).toHaveBeenCalled();
        });
    });

    it('TEST 6: Updating to same status is idempotent and does not add duplicate statusHistory entry', async () => {
        const existingOrder = {
            id: 'order-1',
            status: OrderStatus.DELIVERED,
            statusHistory: [{ status: OrderStatus.DELIVERED }],
            orderSummaries: []
        };

        queryRunnerMock.manager.findOne.mockResolvedValue(existingOrder);

        const result = await service.updateOrderStatus('order-1', { newStatus: OrderStatus.DELIVERED });

        expect(result.message).toBe('Order status remains unchanged.');
        expect(queryRunnerMock.commitTransaction).not.toHaveBeenCalled();
    });

    const orderAccessFixture = () => ({
        id: 'order-1',
        orderId: 'BB100001',
        userId: 'user-owner',
        isDeleted: false,
        totalAmount: 1060,
        orderSummaries: [{ id: 's1', productName: 'Tee', price: 500, quantity: 2, unitCostPrice: 300, totalCost: 600 }],
        statusHistory: [{ status: 'Pending', timestamp: 't', updatedBy: 'admin@shop.com', note: 'n' }],
        payments: []
    });

    const mockOrderLookup = (order: any) => {
        repositoryMock.getRepository = jest.fn(() => ({ findOne: jest.fn().mockResolvedValue(order) }));
    };

    it('TEST 7: Another customer, or a guest without the order token, gets 404 (no enumeration)', async () => {
        mockOrderLookup(orderAccessFixture());

        await expect(service.findOne('order-1', { id: 'user-other', role: 'customer' })).rejects.toMatchObject({ status: 404 });
        await expect(service.findOne('order-1', null)).rejects.toMatchObject({ status: 404 });
        await expect(service.findOne('order-1', null, 'forged.token')).rejects.toMatchObject({ status: 404 });
    });

    it('TEST 7b: Owner and guest-token holder get the customer view without costs, profit or risk data', async () => {
        mockOrderLookup(orderAccessFixture());
        const guestToken = GuestTokenUtil.generate('BB100001');

        for (const result of [
            await service.findOne('order-1', { id: 'user-owner', role: 'customer' }),
            await service.findOne('order-1', null, guestToken)
        ]) {
            const data = result.data as any;
            expect(data.orderId).toBe('BB100001');
            expect(data.orderSummaries[0]).not.toHaveProperty('unitCostPrice');
            expect(data.orderSummaries[0]).not.toHaveProperty('profit');
            expect(data).not.toHaveProperty('riskScore');
            expect(data.statusHistory[0]).not.toHaveProperty('updatedBy');
        }
    });

    it('TEST 7c: Admin gets the full order with profit', async () => {
        mockOrderLookup(orderAccessFixture());

        const data = (await service.findOne('order-1', { id: 'admin-1', role: 'admin' })).data as any;
        expect(data.orderSummaries[0].profit).toBe(400);
    });

    it('TEST 8: Insufficient stock throws error and rolls back transaction', async () => {
        const product = {
            id: 'product-1',
            name: 'Low Stock Item',
            price: 100,
            status: true,
            isApprove: true,
            quantity: 1
        };

        queryRunnerMock.manager.find.mockResolvedValue([product]);

        const dto = {
            paymentMethod: 'COD',
            items: [{ productId: 'product-1', quantity: 5 }]
        };

        await expect(service.create(dto as any, 'user-1')).rejects.toThrow('Insufficient stock for product "Low Stock Item".');
        expect(queryRunnerMock.rollbackTransaction).toHaveBeenCalled();
        expect(queryRunnerMock.release).toHaveBeenCalled();
    });

    it('TEST 11: Invalid State Machine status jump throws 400 Bad Request', async () => {
        const existingOrder = {
            id: 'order-1',
            status: OrderStatus.DELIVERED,
            statusHistory: [],
            orderSummaries: []
        };

        queryRunnerMock.manager.findOne.mockResolvedValue(existingOrder);

        // DELIVERED cannot transition back to PENDING
        await expect(service.updateOrderStatus('order-1', { newStatus: OrderStatus.PENDING })).rejects.toThrow(
            'Invalid status transition from "Delivered" to "Pending".'
        );
        expect(queryRunnerMock.rollbackTransaction).toHaveBeenCalled();
    });

    it('TEST 12: Order cancellation idempotently restocks product quantity and sizeStock with pessimistic lock', async () => {
        const existingOrder = {
            id: 'order-1',
            status: OrderStatus.PENDING,
            statusHistory: [],
            orderSummaries: [
                {
                    productId: 'prod-1',
                    quantity: 2,
                    size: 'L'
                }
            ]
        };

        const product = {
            id: 'prod-1',
            quantity: 5,
            sizeStock: { L: 3, M: 2 }
        };

        queryRunnerMock.manager.findOne.mockImplementation((entityClass: any, options: any) => {
            if (options?.where?.id === 'order-1') {
                return Promise.resolve(existingOrder);
            }
            if (options?.where?.id === 'prod-1') {
                return Promise.resolve(product);
            }
            return Promise.resolve(null);
        });

        const result = await service.updateOrderStatus('order-1', {
            newStatus: OrderStatus.CANCELLED,
            note: 'Customer requested cancellation'
        });

        expect(queryRunnerMock.manager.update).toHaveBeenCalledWith(
            Product,
            'prod-1',
            {
                quantity: 7, // 5 + 2
                sizeStock: { L: 5, M: 2 } // 3 + 2
            }
        );
        expect(result.statusCode).toBe(200);
        expect(queryRunnerMock.commitTransaction).toHaveBeenCalled();
    });

    it('TEST 13: Order-First Stripe flow creates order in PENDING status without calling Stripe API upfront', async () => {
        const product = {
            id: 'product-order-first',
            name: 'Order-First Item',
            price: 1500,
            status: true,
            isApprove: true,
            quantity: 10,
            discountType: 'NONE',
            discountAmount: 0,
            vendorId: 'vendor-1'
        };

        queryRunnerMock.manager.find.mockResolvedValue([product]);

        const dto = {
            paymentMethod: 'Online',
            paymentIntentId: 'PENDING_STRIPE',
            items: [{ productId: 'product-order-first', quantity: 1 }],
            shippingAddress: { city: 'Dhaka', name: 'Zaman', phone: '01900000000', address: 'Dhanmondi' }
        };

        const result = await service.create(dto as any, 'user-1');
        const data = result.data as any;

        expect(result.statusCode).toBe(201);
        expect(data.paymentMethod).toBe('Online');
        expect(data.paymentStatus).toBe(PaymentStatus.PENDING);
        expect(data.paymentIntentId).toBeNull();
        expect((service as any).stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
        expect(queryRunnerMock.commitTransaction).toHaveBeenCalled();
    });

    it('TEST 14: Deadlock ER_LOCK_DEADLOCK triggers exponential backoff retry and succeeds on next attempt', async () => {
        const product = {
            id: 'product-deadlock',
            name: 'Deadlock Test Item',
            price: 800,
            status: true,
            isApprove: true,
            quantity: 5,
            discountType: 'NONE',
            discountAmount: 0
        };

        let attemptsMade = 0;
        queryRunnerMock.manager.findOne.mockImplementation(async (entityClass: any, options: any) => {
            if (entityClass === Product || options?.where?.id === 'product-deadlock') {
                attemptsMade++;
                if (attemptsMade === 1) {
                    const deadlockErr: any = new Error('Deadlock found when trying to get lock; try restarting transaction');
                    deadlockErr.errno = 1213;
                    deadlockErr.code = 'ER_LOCK_DEADLOCK';
                    throw deadlockErr;
                }
                return product;
            }
            return null;
        });

        const dto = {
            paymentMethod: 'COD',
            items: [{ productId: 'product-deadlock', quantity: 1 }],
            shippingAddress: { city: 'Dhaka', name: 'Customer', phone: '01700000000', address: 'Gulshan' }
        };

        const result = await service.create(dto as any, 'user-1');

        expect(result.statusCode).toBe(201);
        expect(attemptsMade).toBeGreaterThanOrEqual(2);
        expect(queryRunnerMock.rollbackTransaction).toHaveBeenCalledTimes(1);
        expect(queryRunnerMock.commitTransaction).toHaveBeenCalledTimes(1);
    });

    it('TEST 15: Lock wait timeout ER_LOCK_WAIT_TIMEOUT exhausts all 3 retries and throws 409 Conflict', async () => {
        let attemptsMade = 0;
        queryRunnerMock.manager.findOne.mockImplementation(async () => {
            attemptsMade++;
            const timeoutErr: any = new Error('Lock wait timeout exceeded; try restarting transaction');
            timeoutErr.errno = 1205;
            timeoutErr.code = 'ER_LOCK_WAIT_TIMEOUT';
            throw timeoutErr;
        });

        const dto = {
            paymentMethod: 'COD',
            items: [{ productId: 'product-timeout', quantity: 1 }]
        };

        await expect(service.create(dto as any, 'user-1')).rejects.toThrow(
            'High concurrency detected on stock reservation. Please try placing your order again in a few moments.'
        );
        expect(attemptsMade).toBe(3);
        expect(queryRunnerMock.rollbackTransaction).toHaveBeenCalledTimes(3);
    });

    it('TEST 16: Order cancellation with multiple items of same product aggregates total and sizeStock restock in strict ASC order', async () => {
        const existingOrder = {
            id: 'order-multi',
            status: OrderStatus.PENDING,
            statusHistory: [],
            orderSummaries: [
                { productId: 'prod-z', quantity: 2, size: 'M' },
                { productId: 'prod-a', quantity: 1, size: 'L' },
                { productId: 'prod-z', quantity: 3, size: 'XL' }
            ]
        };

        const prodA = { id: 'prod-a', quantity: 10, sizeStock: { L: 5 } };
        const prodZ = { id: 'prod-z', quantity: 20, sizeStock: { M: 4, XL: 2 } };

        const lockedOrderList: string[] = [];
        queryRunnerMock.manager.findOne.mockImplementation((entityClass: any, options: any) => {
            if (options?.where?.id === 'order-multi') return Promise.resolve(existingOrder);
            if (options?.where?.id === 'prod-a') {
                lockedOrderList.push('prod-a');
                return Promise.resolve(prodA);
            }
            if (options?.where?.id === 'prod-z') {
                lockedOrderList.push('prod-z');
                return Promise.resolve(prodZ);
            }
            return Promise.resolve(null);
        });

        const result = await service.updateOrderStatus('order-multi', {
            newStatus: OrderStatus.CANCELLED,
            note: 'Multi-item cancellation'
        });

        expect(result.statusCode).toBe(200);
        // Strict ASC Clustered PK ordering: 'prod-a' must be locked before 'prod-z'
        expect(lockedOrderList).toEqual(['prod-a', 'prod-z']);
        // prod-a restock: 10 + 1 = 11, sizeStock.L = 5 + 1 = 6
        expect(queryRunnerMock.manager.update).toHaveBeenCalledWith(
            Product,
            'prod-a',
            { quantity: 11, sizeStock: { L: 6 } }
        );
        // prod-z aggregated restock: 20 + 2 (M) + 3 (XL) = 25, sizeStock: M: 4+2=6, XL: 2+3=5
        expect(queryRunnerMock.manager.update).toHaveBeenCalledWith(
            Product,
            'prod-z',
            { quantity: 25, sizeStock: { M: 6, XL: 5 } }
        );
    });

    it('TEST 17: Order creation dispatches order confirmation email when email is provided', async () => {
        const mockProduct = {
            id: 'prod-email',
            name: 'Email Test Product',
            price: 1500,
            status: true,
            isApprove: true,
            quantity: 10,
            featuredImage: 'https://example.com/item.jpg'
        };

        queryRunnerMock.manager.findOne.mockImplementation((entityClass: any, options: any) => {
            if (options?.where?.id === 'prod-email') return Promise.resolve(mockProduct);
            return Promise.resolve(null);
        });

        const sendOrderConfirmationEmailMock = jest.fn().mockResolvedValue({ success: true, message: 'Sent' });
        (service as any).emailService = {
            sendOrderConfirmationEmail: sendOrderConfirmationEmailMock,
            sendOrderStatusUpdateEmail: jest.fn()
        };

        const result = await service.create({
            paymentMethod: 'COD',
            items: [{ productId: 'prod-email', quantity: 1 }],
            shippingAddress: {
                name: 'Majba Customer',
                phone: '01812345678',
                email: 'customer@test.com',
                address: 'Dhanmondi',
                city: 'Dhaka'
            }
        } as any, 'user-123');

        expect(result.statusCode).toBe(201);
        expect(sendOrderConfirmationEmailMock).toHaveBeenCalledWith(
            expect.objectContaining({
                to: 'customer@test.com',
                customerName: 'Majba Customer',
                orderId: 'BB123456',
                paymentMethod: 'COD'
            })
        );
    });

    it('TEST 18: Order status update dispatches status update email when customer email is present', async () => {
        const existingOrder: any = {
            id: 'order-status-test',
            orderId: 'BB998877',
            status: OrderStatus.PENDING,
            totalAmount: 1800,
            paymentMethod: 'COD',
            shippingAddress: {
                name: 'Majba Customer',
                email: 'customer@test.com',
                address: 'Gulshan',
                city: 'Dhaka'
            },
            statusHistory: []
        };

        queryRunnerMock.manager.findOne.mockImplementation((entityClass: any, options: any) => {
            if (options?.where?.id === 'order-status-test') return Promise.resolve(existingOrder);
            return Promise.resolve(null);
        });

        const sendOrderStatusUpdateEmailMock = jest.fn().mockResolvedValue({ success: true, message: 'Sent' });
        (service as any).emailService = {
            sendOrderConfirmationEmail: jest.fn(),
            sendOrderStatusUpdateEmail: sendOrderStatusUpdateEmailMock
        };

        const result = await service.updateOrderStatus('order-status-test', {
            newStatus: OrderStatus.PROCESSING,
            note: 'Approved by admin'
        });

        expect(result.statusCode).toBe(200);
        expect(sendOrderStatusUpdateEmailMock).toHaveBeenCalledWith(
            expect.objectContaining({
                to: 'customer@test.com',
                orderId: 'BB998877',
                status: OrderStatus.PROCESSING
            })
        );
    });

    it('TEST 19: Email dispatch failure is non-blocking and does not fail order creation', async () => {
        const mockProduct = {
            id: 'prod-email-resilient',
            name: 'Resilience Test Product',
            price: 1200,
            status: true,
            isApprove: true,
            quantity: 5
        };

        queryRunnerMock.manager.findOne.mockImplementation((entityClass: any, options: any) => {
            if (options?.where?.id === 'prod-email-resilient') return Promise.resolve(mockProduct);
            return Promise.resolve(null);
        });

        // Simulating SMTP failure (e.g. ECONNREFUSED or network timeout)
        const sendOrderConfirmationEmailMock = jest.fn().mockRejectedValue(new Error('SMTP Connection Timed Out'));
        (service as any).emailService = {
            sendOrderConfirmationEmail: sendOrderConfirmationEmailMock,
            sendOrderStatusUpdateEmail: jest.fn()
        };

        const result = await service.create({
            paymentMethod: 'COD',
            items: [{ productId: 'prod-email-resilient', quantity: 1 }],
            shippingAddress: {
                name: 'Resilient Customer',
                email: 'error-prone@test.com',
                phone: '01700000000'
            }
        } as any, 'user-resilient');

        // Order transaction must still succeed with 201 Created
        expect(result.statusCode).toBe(201);
        expect(sendOrderConfirmationEmailMock).toHaveBeenCalled();
    });

    it('TEST 20: Order placement creates customer in-app notification and emits socket event to customer room', async () => {
        const mockProduct = {
            id: 'prod-notif-1',
            name: 'Notification Test T-Shirt',
            price: 1500,
            status: true,
            isApprove: true,
            quantity: 10
        };

        queryRunnerMock.manager.findOne.mockImplementation((entityClass: any, options: any) => {
            if (options?.where?.id === 'prod-notif-1') return Promise.resolve(mockProduct);
            return Promise.resolve(null);
        });

        const createOrderNotificationMock = jest.fn().mockResolvedValue({ id: 'notif-1' });
        const createAdminOrderNotificationMock = jest.fn().mockResolvedValue({ id: 'admin-notif-1' });
        const emitToRoomMock = jest.fn();

        (service as any).notificationService = {
            createOrderNotification: createOrderNotificationMock,
            createAdminOrderNotification: createAdminOrderNotificationMock
        };
        (service as any).socketService = {
            emitToRoom: emitToRoomMock
        };

        const result = await service.create({
            paymentMethod: 'COD',
            items: [{ productId: 'prod-notif-1', quantity: 1 }],
            shippingAddress: {
                name: 'Majba Customer',
                email: 'majba@test.com',
                phone: '01700000000',
                city: 'Dhaka',
                address: 'Mirpur'
            }
        } as any, 'customer-user-123');

        expect(result.statusCode).toBe(201);

        // 1. In-app customer notification created
        expect(createOrderNotificationMock).toHaveBeenCalledWith(
            'customer-user-123',
            'BB123456',
            'Order Placed',
            expect.stringContaining('Your order #BB123456 has been placed successfully')
        );

        // 2. Admin notification also created
        expect(createAdminOrderNotificationMock).toHaveBeenCalled();

        // 3. Socket event emitted to customer user room
        expect(emitToRoomMock).toHaveBeenCalledWith(
            'user_customer-user-123',
            'order_created',
            expect.objectContaining({
                orderNumber: 'BB123456',
                status: OrderStatus.PENDING
            })
        );
    });

    it('TEST 21: Order status update resolves customer userId and creates customer notification', async () => {
        const existingOrder: any = {
            id: 'order-status-notif-test',
            orderId: 'BB554433',
            userId: 'customer-user-456',
            status: OrderStatus.PENDING,
            totalAmount: 2500,
            paymentMethod: 'COD',
            shippingAddress: {
                name: 'Sadia',
                email: 'sadia@test.com',
                phone: '01600000000'
            },
            statusHistory: []
        };

        queryRunnerMock.manager.findOne.mockImplementation((entityClass: any, options: any) => {
            if (options?.where?.id === 'order-status-notif-test') return Promise.resolve(existingOrder);
            return Promise.resolve(null);
        });

        const createOrderNotificationMock = jest.fn().mockResolvedValue({ id: 'notif-status-1' });
        const emitToRoomMock = jest.fn();

        (service as any).notificationService = {
            createOrderNotification: createOrderNotificationMock
        };
        (service as any).socketService = {
            emitToRoom: emitToRoomMock
        };

        const result = await service.updateOrderStatus('order-status-notif-test', {
            newStatus: OrderStatus.PROCESSING,
            note: 'Package is being packed'
        });

        expect(result.statusCode).toBe(200);

        // Verify customer notification was triggered
        expect(createOrderNotificationMock).toHaveBeenCalledWith(
            'customer-user-456',
            'BB554433',
            OrderStatus.PROCESSING,
            'Package is being packed'
        );

        // Verify customer socket room was notified
        expect(emitToRoomMock).toHaveBeenCalledWith(
            'user_customer-user-456',
            'order_status_updated',
            expect.objectContaining({
                rawOrderId: 'BB554433',
                status: OrderStatus.PROCESSING
            })
        );
    });

    it('TEST 22: Order creation resolves customer from matching email when explicit userId is null', async () => {
        const mockProduct = {
            id: 'prod-resolve-user',
            name: 'Resolvable T-Shirt',
            price: 990,
            status: true,
            isApprove: true,
            quantity: 5
        };

        queryRunnerMock.manager.findOne.mockImplementation((entityClass: any, options: any) => {
            if (options?.where?.id === 'prod-resolve-user') return Promise.resolve(mockProduct);
            return Promise.resolve(null);
        });

        // Mock DataSource getRepository(User).findOne to return a registered user
        const mockUserRepo = {
            findOne: jest.fn().mockResolvedValue({ id: 'resolved-user-789', email: 'registered@user.com' })
        };
        (service as any).dataSource.getRepository = jest.fn().mockReturnValue(mockUserRepo);

        const createOrderNotificationMock = jest.fn().mockResolvedValue({ id: 'notif-resolved' });
        (service as any).notificationService = {
            createOrderNotification: createOrderNotificationMock,
            createAdminOrderNotification: jest.fn().mockResolvedValue({ id: 'admin-notif' })
        };
        (service as any).socketService = {
            emitToRoom: jest.fn()
        };

        const result = await service.create({
            paymentMethod: 'COD',
            items: [{ productId: 'prod-resolve-user', quantity: 1 }],
            shippingAddress: {
                name: 'Registered User',
                email: 'registered@user.com',
                phone: '01800000000'
            }
        } as any, null as any); // explicit userId is NULL!

        expect(result.statusCode).toBe(201);

        // Notification must be delivered to the resolved user ID
        expect(createOrderNotificationMock).toHaveBeenCalledWith(
            'resolved-user-789',
            'BB123456',
            'Order Placed',
            expect.stringContaining('Your order #BB123456 has been placed successfully')
        );
    });

    describe('blacklist and purchasable checks on create', () => {
        const onSale = {
            id: 'p-on-sale',
            name: 'Panjabi',
            price: 1000,
            quantity: 10,
            status: true,
            isApprove: true,
            discountType: 'NONE',
            discountAmount: 0,
            vendorId: 'vendor-1'
        };
        const codDto = (items: any[]) => ({
            paymentMethod: 'COD',
            items,
            shippingAddress: { city: 'Dhaka', name: 'Karim', phone: '01700000000', address: 'Banani' }
        });
        const errorOf = async (p: Promise<unknown>): Promise<HttpException> => {
            try {
                await p;
            } catch (e) {
                return e as HttpException;
            }
            throw new Error('expected the order to be refused');
        };

        it('refuses a HARD_BLOCK phone with 403 ORDER_BLOCKED and saves nothing', async () => {
            queryRunnerMock.manager.find.mockResolvedValue([onSale]);
            const findActiveHardBlock = jest.fn().mockResolvedValue({ id: 'bl-1', subjectType: 'PHONE' });
            (service as any).blacklistService = { findActiveHardBlock };

            const err = await errorOf(service.create(codDto([{ productId: 'p-on-sale', quantity: 1 }]) as any, null, { clientIp: '203.0.113.9' }));

            expect(err.getStatus()).toBe(403);
            expect((err.getResponse() as any).code).toBe('ORDER_BLOCKED');
            expect(findActiveHardBlock).toHaveBeenCalledWith(queryRunnerMock.manager, {
                phone: expect.stringContaining('1700000000'),
                ip: '203.0.113.9'
            });
            expect(queryRunnerMock.rollbackTransaction).toHaveBeenCalled();
            expect(queryRunnerMock.commitTransaction).not.toHaveBeenCalled();
        });

        it('fails closed: a blacklist lookup error aborts the order', async () => {
            queryRunnerMock.manager.find.mockResolvedValue([onSale]);
            (service as any).blacklistService = { findActiveHardBlock: jest.fn().mockRejectedValue(new Error('db down')) };

            await expect(service.create(codDto([{ productId: 'p-on-sale', quantity: 1 }]) as any, null)).rejects.toBeDefined();
            expect(queryRunnerMock.commitTransaction).not.toHaveBeenCalled();
        });

        it('checks only the phone, not the IP, for an order an admin places', async () => {
            queryRunnerMock.manager.find.mockResolvedValue([onSale]);
            const findActiveHardBlock = jest.fn().mockResolvedValue(null);
            (service as any).blacklistService = { findActiveHardBlock };

            const result = await service.create(codDto([{ productId: 'p-on-sale', quantity: 1 }]) as any, null, {
                placedByAdminId: 'admin-1',
                clientIp: '10.0.0.5'
            });

            expect(result.statusCode).toBe(201);
            expect(findActiveHardBlock).toHaveBeenCalledWith(queryRunnerMock.manager, expect.objectContaining({ ip: null }));
        });

        it('refuses an inactive or unapproved product with 400 PRODUCT_UNAVAILABLE', async () => {
            queryRunnerMock.manager.find.mockResolvedValue([{ ...onSale, isApprove: false }]);

            const err = await errorOf(service.create(codDto([{ productId: 'p-on-sale', quantity: 1 }]) as any, null));

            expect(err.getStatus()).toBe(400);
            expect((err.getResponse() as any).code).toBe('PRODUCT_UNAVAILABLE');
            expect(queryRunnerMock.commitTransaction).not.toHaveBeenCalled();
        });

        it('refuses an order whose items have no payable price (floor price)', async () => {
            queryRunnerMock.manager.find.mockResolvedValue([{ ...onSale, price: 0 }]);

            const err = await errorOf(service.create(codDto([{ productId: 'p-on-sale', quantity: 1 }]) as any, null));

            expect(err.getStatus()).toBe(400);
            expect((err.getResponse() as any).code).toBe('ORDER_TOTAL_TOO_LOW');
            expect(queryRunnerMock.commitTransaction).not.toHaveBeenCalled();
        });

        it('charges the outside-Dhaka fee when "Dhaka" is only part of the address text', async () => {
            queryRunnerMock.manager.find.mockResolvedValue([onSale]);
            const dto = codDto([{ productId: 'p-on-sale', quantity: 1 }]);
            dto.shippingAddress.city = 'Chattogram, near Dhaka Hotel';

            const result = await service.create(dto as any, null);

            expect((result.data as any).deliveryCharge).toBe(120);
        });

        it('refuses a sized product ordered without a size with 400 SIZE_REQUIRED', async () => {
            queryRunnerMock.manager.find.mockResolvedValue([{ ...onSale, sizeStock: { M: 5, L: 5 } }]);

            const err = await errorOf(service.create(codDto([{ productId: 'p-on-sale', quantity: 1 }]) as any, null));

            expect(err.getStatus()).toBe(400);
            expect((err.getResponse() as any).code).toBe('SIZE_REQUIRED');
        });
    });

    describe('manual move to SHIPPED', () => {
        const lockedOrder = (over: any) => ({
            id: 'o1', orderId: 'BB1', status: 'Processing', paymentMethod: 'SSLCOMMERZ', paymentStatus: 'Unpaid',
            orderSummaries: [], shippingAddress: { phone: '01700000000' }, statusHistory: [], ...over
        });

        it('refuses to ship an unpaid online order from the admin panel', async () => {
            queryRunnerMock.manager.findOne = jest.fn().mockResolvedValue(lockedOrder({}));
            await expect(
                service.updateOrderStatus('o1', { newStatus: 'Shipped' } as any, { id: 'admin-1', role: 'admin' })
            ).rejects.toThrow(/not paid/);
            expect(queryRunnerMock.commitTransaction).not.toHaveBeenCalled();
        });

        it('refuses to ship a customer on risk hold, and fails closed when risk data is unavailable', async () => {
            queryRunnerMock.manager.findOne = jest.fn().mockResolvedValue(lockedOrder({ paymentMethod: 'COD', paymentStatus: 'Pending' }));
            (service as any).blacklistService = {
                evaluateRiskForCustomer: jest.fn().mockResolvedValue({ fulfillmentHold: true, policyDecision: 'HOLD', reason: 'fraud' })
            };
            await expect(
                service.updateOrderStatus('o1', { newStatus: 'Shipped' } as any, { id: 'admin-1', role: 'admin' })
            ).rejects.toThrow(/risk hold/);

            (service as any).blacklistService = { evaluateRiskForCustomer: jest.fn().mockRejectedValue(new Error('db')) };
            await expect(
                service.updateOrderStatus('o1', { newStatus: 'Shipped' } as any, { id: 'admin-1', role: 'admin' })
            ).rejects.toThrow(/unavailable/);
        });
    });

    describe('calculateOrderPreview purchasability', () => {
        it('flags lines that cannot be bought, leaves them out of the total and blocks checkout', async () => {
            (service as any).productRepository = {
                findAll: jest.fn().mockResolvedValue([
                    { id: 'live', name: 'Live', price: 500, status: true, isApprove: true, isDeleted: false, sizeStock: { M: 3 } },
                    { id: 'draft', name: 'Draft', price: 900, status: false, isApprove: true, isDeleted: false }
                ])
            };
            (service as any).dataSource.getRepository = jest.fn().mockReturnValue({ findOne: jest.fn().mockResolvedValue(null) });

            const res = await service.calculateOrderPreview({
                items: [
                    { productId: 'live', quantity: 2, size: 'M' },
                    { productId: 'draft', quantity: 1 }
                ],
                city: 'Dhaka'
            });
            const data = res.data as any;

            expect(data.subtotal).toBe(1000);
            expect(data.canCheckout).toBe(false);
            expect(data.unavailableItems).toEqual([
                expect.objectContaining({ productId: 'draft', code: 'PRODUCT_UNAVAILABLE' })
            ]);
            expect(data.items.find((i: any) => i.productId === 'draft')).toEqual(
                expect.objectContaining({ purchasable: false, productName: 'Draft', itemSubtotal: 0 })
            );
        });

        it('allows checkout when every line is on sale with a valid size', async () => {
            (service as any).productRepository = {
                findAll: jest.fn().mockResolvedValue([
                    { id: 'live', name: 'Live', price: 500, status: true, isApprove: true, isDeleted: false, sizeStock: { M: 3 } }
                ])
            };
            (service as any).dataSource.getRepository = jest.fn().mockReturnValue({ findOne: jest.fn().mockResolvedValue(null) });

            const res = await service.calculateOrderPreview({ items: [{ productId: 'live', quantity: 1, size: 'M' }], city: 'Dhaka' });

            expect((res.data as any).canCheckout).toBe(true);
            expect((res.data as any).unavailableItems).toEqual([]);
        });
    });
});
