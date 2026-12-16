import { Type } from 'class-transformer';
import {
    IsIn,
    IsNumber,
    IsOptional,
    IsPositive,
    IsString,
    IsUUID,
    MaxLength,
    MinLength,
} from 'class-validator';

export class InitiateAdminRefundDto {
    @IsUUID()
    paymentId: string;

    /** Major currency units; the service enforces the refundable balance. */
    @Type(() => Number)
    @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
    @IsPositive()
    amount: number;

    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string;

    @IsOptional()
    @IsString()
    @MinLength(8)
    @MaxLength(128)
    idempotencyKey?: string;
}

export const ADMIN_REFUND_ACTIONS = ['MARK_SUCCEEDED', 'MARK_FAILED'] as const;
export type AdminRefundAction = (typeof ADMIN_REFUND_ACTIONS)[number];

export class AdminRefundActionDto {
    @IsIn(ADMIN_REFUND_ACTIONS)
    action: AdminRefundAction;

    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string;
}

export class StripeInitDto {
    @IsString()
    @MinLength(1)
    @MaxLength(64)
    orderId: string;
}

/** Shared paging + filter query for the admin refund and dead-letter lists. */
export class AdminPaymentListQueryDto {
    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    page?: number;

    @IsOptional()
    @Type(() => Number)
    @IsNumber()
    limit?: number;

    @IsOptional()
    @IsString()
    @MaxLength(100)
    search?: string;

    @IsOptional()
    @IsString()
    @MaxLength(40)
    status?: string;

    @IsOptional()
    @IsString()
    @MaxLength(60)
    eventType?: string;

    @IsOptional()
    @IsString()
    includeMetrics?: string;
}
