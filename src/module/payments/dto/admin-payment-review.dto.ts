import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export const ADMIN_PAYMENT_REVIEW_ACTIONS = ['APPROVE', 'REJECT', 'HOLD'] as const;
export type AdminPaymentReviewAction = (typeof ADMIN_PAYMENT_REVIEW_ACTIONS)[number];

export class AdminPaymentReviewDto {
    @IsIn(ADMIN_PAYMENT_REVIEW_ACTIONS)
    action: AdminPaymentReviewAction;

    @IsString()
    @MinLength(3)
    @MaxLength(500)
    reason: string;

    /**
     * Required to REJECT an attempt the gateway reports as charged: the reference of the refund
     * already issued to the customer in the gateway's merchant panel. Recorded in the audit log.
     */
    @IsOptional()
    @IsString()
    @MinLength(3)
    @MaxLength(120)
    externalRefundReference?: string;
}
