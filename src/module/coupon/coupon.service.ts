import { ProductPricingResolver } from "../../utils/pricing.engine";
import {
    computePercentageAmount,
    fromPaisa,
    toBasisPoints,
    toPaisaBigInt
} from '../../utils/pricing-resolver.util';
import { chargeForClientZone } from '../../configs/delivery-zones';
import { capCouponDiscount } from '../../utils/order-floor.util';
import { MegaDiscount } from "../setting/mega-discount/entities/mega-discount.entity";
import { SINGLETON_MEGA_DISCOUNT_ID } from "../setting/mega-discount/mega-discount.repository";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource, In } from "typeorm";
import { Product } from '../inventory/product/entities/product.entity';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { QueryRunner } from 'typeorm';
import { ResponseUtils, ApiResponse } from '../../utils/response.utils';
import { CouponRepository } from './coupon.repository';
import { CouponUsageRepository } from './coupon-usage.repository';
import { ProductRepository } from '../inventory/product/product.repository';
import { Coupon } from './entity/coupon.entity';
import { CouponUsage } from './entity/coupon-usage.entity';
import { CreateCouponDto } from './dto/create-coupon.dto';
import { UpdateCouponDto } from './dto/update-coupon.dto';
import { ValidateCouponDto } from './dto/validate-coupon.dto';
import { CouponDiscountType } from '../../enums/coupon.enum';
import { normalizeBDPhone } from '../../utils/phone-normalizer.util';
import { EntityManager } from 'typeorm';

@Injectable()
export class CouponService {
    constructor(
        private readonly couponRepository: CouponRepository,
        private readonly couponUsageRepository: CouponUsageRepository,
        private readonly productRepository: ProductRepository,
        @InjectDataSource() private readonly dataSource: DataSource
    ) {}

    /** Canonical BD phone (as stored on coupon usages), or null when absent/invalid. */
    private static canonicalPhone(raw: string | null | undefined): string | null {
        if (!raw || !String(raw).trim()) return null;
        try {
            return normalizeBDPhone(String(raw)) || null;
        } catch {
            return null;
        }
    }

    /** Prior uses of a coupon by this customer: the signed-in user OR the phone number. */
    static async countPriorUsage(manager: EntityManager, couponId: string, userId: string | null, phone: string | null): Promise<number> {
        const qb = manager.createQueryBuilder(CouponUsage, 'usage').where('usage.couponId = :couponId', { couponId });
        if (userId && phone) {
            qb.andWhere('(usage.userId = :userId OR usage.phone = :phone)', { userId, phone });
        } else if (userId) {
            qb.andWhere('usage.userId = :userId', { userId });
        } else if (phone) {
            qb.andWhere('usage.phone = :phone', { phone });
        } else {
            return 0;
        }
        return qb.getCount();
    }

    private roundTwoDecimals(num: number): number {
        return Math.round((num + Number.EPSILON) * 100) / 100;
    }

    evaluateCouponBreakdown(
        coupon: Coupon,
        subtotal: number,
        deliveryCharge: number
    ): { merchandiseDiscountAmount: number; shippingDiscountAmount: number; discountAmount: number } {
        if (coupon.discountType === CouponDiscountType.FREE_SHIPPING) {
            const shippingDiscountAmount = fromPaisa(toPaisaBigInt(deliveryCharge));
            return {
                merchandiseDiscountAmount: 0,
                shippingDiscountAmount,
                discountAmount: shippingDiscountAmount
            };
        }

        const subtotalPaisa = toPaisaBigInt(subtotal);
        let discountPaisa = 0n;

        if (coupon.discountType === CouponDiscountType.PERCENTAGE) {
            const pctBps = toBasisPoints(Number(coupon.discountValue || 0));
            discountPaisa = computePercentageAmount(subtotalPaisa, pctBps);
            if (coupon.maxDiscountAmount && Number(coupon.maxDiscountAmount) > 0) {
                const maxCapPaisa = toPaisaBigInt(Number(coupon.maxDiscountAmount));
                if (discountPaisa > maxCapPaisa) discountPaisa = maxCapPaisa;
            }
        } else if (coupon.discountType === CouponDiscountType.FIXED_AMOUNT) {
            const fixedPaisa = toPaisaBigInt(Number(coupon.discountValue || 0));
            discountPaisa = fixedPaisa > subtotalPaisa ? subtotalPaisa : fixedPaisa;
        }

        // Floor price: a coupon never takes the merchandise total below the configured minimum share.
        const merchandiseDiscountAmount = capCouponDiscount(subtotal, fromPaisa(discountPaisa));
        return {
            merchandiseDiscountAmount,
            shippingDiscountAmount: 0,
            discountAmount: merchandiseDiscountAmount
        };
    }

    evaluateCouponDiscount(coupon: Coupon, subtotal: number, deliveryCharge: number): number {
        return this.evaluateCouponBreakdown(coupon, subtotal, deliveryCharge).discountAmount;
    }

    async calculateCouponPreview(dto: ValidateCouponDto, userId?: string): Promise<ApiResponse<any>> {
        const normalizedCode = dto.code.trim().toUpperCase();
        const coupon = await this.couponRepository.findOneByQuery({ code: normalizedCode, isActive: true });

        if (!coupon || coupon.isDeleted) {
            throw new HttpException('Invalid or expired coupon code.', HttpStatus.BAD_REQUEST);
        }

        const now = new Date();
        if (coupon.startDate && new Date(coupon.startDate) > now) {
            throw new HttpException('Coupon is not active yet.', HttpStatus.BAD_REQUEST);
        }
        if (coupon.endDate && new Date(coupon.endDate) < now) {
            throw new HttpException('Coupon code has expired.', HttpStatus.BAD_REQUEST);
        }

        if (coupon.usageLimit && coupon.usageLimit > 0 && coupon.usageCount >= coupon.usageLimit) {
            throw new HttpException('Coupon usage limit has been reached.', HttpStatus.BAD_REQUEST);
        }

        // Fetch active mega discount if available
        let megaDiscountRecord: MegaDiscount | null = null;
        try {
            megaDiscountRecord = await this.dataSource.getRepository(MegaDiscount).findOne({
                where: { id: SINGLETON_MEGA_DISCOUNT_ID }
            });
        } catch {
            throw new HttpException(
                'Pricing is temporarily unavailable. Please try again.',
                HttpStatus.SERVICE_UNAVAILABLE
            );
        }

        // Batch-load all unique products in a single query to prevent N+1 lookups
        const uniqueProductIds = Array.from(
            new Set((dto.items || []).map((item) => item.productId).filter(Boolean))
        );
        const products = uniqueProductIds.length > 0
            ? await this.dataSource.getRepository(Product).find({
                  where: { id: In(uniqueProductIds) }
              })
            : [];
        const productMap = new Map<string, Product>(products.map((p) => [p.id, p]));

        // Calculate server subtotal with ProductPricingResolver
        let serverSubtotal = 0;
        for (const item of dto.items || []) {
            const product = productMap.get(item.productId);
            if (product) {
                const unitPrice = ProductPricingResolver.resolveUnitPrice({
                    price: Number(product.price) || 0,
                    discountType: product.discountType,
                    discountAmount: Number(product.discountAmount) || 0
                }, megaDiscountRecord);
                serverSubtotal += unitPrice * (Number(item.quantity) || 1);
            }
        }

        if (coupon.minOrderAmount && serverSubtotal < Number(coupon.minOrderAmount)) {
            throw new HttpException(
                `Minimum order amount of ৳${coupon.minOrderAmount} required for this coupon.`,
                HttpStatus.BAD_REQUEST
            );
        }

        // Same per-customer rule as order create (signed-in user OR phone), so a guest is told now
        // rather than at "Place Order" when the coupon was already used with this phone.
        if (coupon.userUsageLimit && coupon.userUsageLimit > 0) {
            const phone = CouponService.canonicalPhone(dto.phone);
            if (userId || phone) {
                const used = await CouponService.countPriorUsage(this.dataSource.manager, coupon.id, userId ?? null, phone);
                if (used >= coupon.userUsageLimit) {
                    throw new HttpException('You have reached your maximum usage limit for this coupon.', HttpStatus.BAD_REQUEST);
                }
            }
        }

        // Only an exact zone id or district gets the inside-Dhaka fee (no substring matching).
        const deliveryCharge = chargeForClientZone(dto.deliveryZone);
        const { merchandiseDiscountAmount, shippingDiscountAmount, discountAmount } =
            this.evaluateCouponBreakdown(coupon, serverSubtotal, deliveryCharge);
        const finalTotal = this.roundTwoDecimals(
            Math.max(0, serverSubtotal - merchandiseDiscountAmount + deliveryCharge - shippingDiscountAmount)
        );

        return ResponseUtils.successResponseHandler(200, 'Coupon applied successfully.', 'data', {
            valid: true,
            couponId: coupon.id,
            couponCode: coupon.code,
            discountType: coupon.discountType,
            discountValue: coupon.discountValue,
            subtotal: this.roundTwoDecimals(serverSubtotal),
            deliveryCharge,
            merchandiseDiscountAmount,
            shippingDiscountAmount,
            discountAmount,
            finalTotal
        });
    }

    async redeemCouponInTransaction(
        queryRunner: QueryRunner,
        code: string,
        serverSubtotal: number,
        deliveryCharge: number,
        userId: string | null,
        orderId: string,
        phone?: string | null
    ): Promise<{
        couponId: string;
        couponCode: string;
        discountAmount: number;
        merchandiseDiscountAmount: number;
        shippingDiscountAmount: number;
        discountType: CouponDiscountType;
    }> {
        const normalizedCode = code.trim().toUpperCase();

        // 1. Lock Coupon row FOR UPDATE
        const coupon = await queryRunner.manager
            .createQueryBuilder(Coupon, 'coupon')
            .where('coupon.code = :code', { code: normalizedCode })
            .andWhere('coupon.isActive = :isActive', { isActive: true })
            .andWhere('coupon.isDeleted = :isDeleted', { isDeleted: false })
            .setLock('pessimistic_write')
            .getOne();

        if (!coupon) {
            throw new HttpException('Coupon code is invalid, expired, or unavailable.', HttpStatus.CONFLICT);
        }

        const now = new Date();
        if (coupon.startDate && new Date(coupon.startDate) > now) {
            throw new HttpException('Coupon is not active yet.', HttpStatus.CONFLICT);
        }
        if (coupon.endDate && new Date(coupon.endDate) < now) {
            throw new HttpException('Coupon has expired.', HttpStatus.CONFLICT);
        }

        if (coupon.usageLimit && coupon.usageLimit > 0 && coupon.usageCount >= coupon.usageLimit) {
            throw new HttpException('Coupon usage limit has been reached. Please remove coupon and try again.', HttpStatus.CONFLICT);
        }

        if (coupon.minOrderAmount && serverSubtotal < Number(coupon.minOrderAmount)) {
            throw new HttpException(`Minimum order subtotal of ৳${coupon.minOrderAmount} required for this coupon.`, HttpStatus.CONFLICT);
        }

        // 2. Locked User & Phone Usage Check (Phone-bound concurrency protection)
        if (coupon.userUsageLimit && coupon.userUsageLimit > 0) {
            const usageCount = await CouponService.countPriorUsage(queryRunner.manager, coupon.id, userId, phone || null);
            if (usageCount >= coupon.userUsageLimit) {
                throw new HttpException('You have reached the maximum usage limit for this coupon.', HttpStatus.CONFLICT);
            }
        }

        // 3. Calculate Server Discount (separated into merchandise vs shipping)
        const { merchandiseDiscountAmount, shippingDiscountAmount, discountAmount } =
            this.evaluateCouponBreakdown(coupon, serverSubtotal, deliveryCharge);

        // 4. Create CouponUsage Record
        const couponUsage = queryRunner.manager.create(CouponUsage, {
            couponId: coupon.id,
            userId: userId || null,
            phone: phone || null,
            orderId,
            discountAmount
        } as any);
        await queryRunner.manager.save(couponUsage);

        // 5. Increment usageCount
        coupon.usageCount = (coupon.usageCount || 0) + 1;
        await queryRunner.manager.save(coupon);

        return {
            couponId: coupon.id,
            couponCode: coupon.code,
            discountAmount,
            merchandiseDiscountAmount,
            shippingDiscountAmount,
            discountType: coupon.discountType
        };
    }

    // Admin CRUD Operations
    async create(dto: CreateCouponDto): Promise<ApiResponse<Coupon>> {
        const normalizedCode = dto.code.trim().toUpperCase();
        const existing = await this.couponRepository.findOneByQuery({ code: normalizedCode });

        if (existing) {
            throw new HttpException('Coupon code already exists.', HttpStatus.BAD_REQUEST);
        }

        if (dto.startDate && dto.endDate && new Date(dto.startDate) >= new Date(dto.endDate)) {
            throw new HttpException('End date must be after start date.', HttpStatus.BAD_REQUEST);
        }

        const coupon = await this.couponRepository.create({
            ...dto,
            code: normalizedCode,
            minOrderAmount: dto.minOrderAmount || 0,
            discountValue: dto.discountValue || 0,
            usageLimit: dto.usageLimit ? dto.usageLimit : null,
            userUsageLimit: dto.userUsageLimit ? dto.userUsageLimit : null,
            isActive: dto.isActive !== undefined ? dto.isActive : true
        } as any);

        return ResponseUtils.successResponseHandler(201, 'Coupon created successfully.', 'data', coupon);
    }

    async findAll(page = 1, limit = 10, search?: string): Promise<ApiResponse<any>> {
        const queryBuilder = this.couponRepository;
        const result = await queryBuilder.paginate({
            page,
            limit,
            order: { createdAt: 'DESC' }
        });

        return ResponseUtils.successResponseHandler(200, 'Coupons fetched successfully.', 'data', result);
    }

    async findOne(id: string): Promise<ApiResponse<Coupon>> {
        const coupon = await this.couponRepository.findOne(id);
        if (!coupon || coupon.isDeleted) {
            throw new HttpException('Coupon not found.', HttpStatus.NOT_FOUND);
        }
        return ResponseUtils.successResponseHandler(200, 'Coupon details fetched.', 'data', coupon);
    }

    async update(id: string, dto: UpdateCouponDto): Promise<ApiResponse<Coupon>> {
        const coupon = await this.couponRepository.findOne(id);
        if (!coupon || coupon.isDeleted) {
            throw new HttpException('Coupon not found.', HttpStatus.NOT_FOUND);
        }

        if (dto.usageLimit !== undefined && dto.usageLimit !== null && dto.usageLimit < coupon.usageCount) {
            throw new HttpException(
                `Usage limit cannot be set below current usages count (${coupon.usageCount}).`,
                HttpStatus.BAD_REQUEST
            );
        }

        if (dto.code) {
            const normalizedCode = dto.code.trim().toUpperCase();
            if (normalizedCode !== coupon.code) {
                const existing = await this.couponRepository.findOneByQuery({ code: normalizedCode });
                if (existing) {
                    throw new HttpException('Coupon code already in use.', HttpStatus.BAD_REQUEST);
                }
                dto.code = normalizedCode;
            }
        }

        const effectiveStartDate = dto.startDate !== undefined ? dto.startDate : coupon.startDate;
        const effectiveEndDate = dto.endDate !== undefined ? dto.endDate : coupon.endDate;
        if (effectiveStartDate && effectiveEndDate && new Date(effectiveStartDate) >= new Date(effectiveEndDate)) {
            throw new HttpException('End date must be after start date.', HttpStatus.BAD_REQUEST);
        }

        const updatePayload: any = { ...dto };
        if ('usageLimit' in dto) {
            updatePayload.usageLimit = dto.usageLimit ? dto.usageLimit : null;
        }
        if ('userUsageLimit' in dto) {
            updatePayload.userUsageLimit = dto.userUsageLimit ? dto.userUsageLimit : null;
        }

        const updated = await this.couponRepository.update(id, updatePayload);
        return ResponseUtils.successResponseHandler(200, 'Coupon updated successfully.', 'data', updated!);
    }

    async softDelete(id: string): Promise<ApiResponse<null>> {
        const coupon = await this.couponRepository.findOne(id);
        if (!coupon) {
            throw new HttpException('Coupon not found.', HttpStatus.NOT_FOUND);
        }
        await this.couponRepository.softDelete(id);
        return ResponseUtils.successResponseHandler(200, 'Coupon deleted successfully.', 'data', null);
    }
}
