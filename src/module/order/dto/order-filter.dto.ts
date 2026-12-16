import { FilterDto } from "../../core/dto/filter.dto";
import { IsIn, IsOptional } from 'class-validator';
import { OrderStatus, PaymentStatus } from "../../../enums/order-status.enum";

export class OrdersFilterDto extends FilterDto {
    @IsOptional()
    userId?: string;

    @IsOptional()
    vendorId?: string;

    @IsOptional()
    status?: OrderStatus;

    @IsOptional()
    orderId?: string;

    @IsOptional()
    paymentStatus?: PaymentStatus;

    @IsOptional()
    search?: string;

    @IsOptional()
    trxId?: string;

    @IsOptional()
    paymentMethod?: string;

    /** Archived orders are hidden unless asked for: `include` lists both, `only` just archived. */
    @IsOptional()
    @IsIn(['exclude', 'include', 'only'])
    archived?: 'exclude' | 'include' | 'only';
}
