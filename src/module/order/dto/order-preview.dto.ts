import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    IsArray,
    IsObject,
    IsOptional,
    IsString,
    MaxLength,
    ValidateNested,
} from 'class-validator';
import { OrderItemDto, ShippingAddressDto } from './create-order.dto';

/**
 * Body of POST /orders/preview. Same item and address shapes as order create, so the
 * preview can never accept something create would reject. Prices in the body are ignored;
 * the service prices from the catalogue.
 */
export class OrderPreviewDto {
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(100)
    @ValidateNested({ each: true })
    @Type(() => OrderItemDto)
    items?: OrderItemDto[];

    /** Legacy alias for `items` still sent by older storefront builds. */
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(100)
    @ValidateNested({ each: true })
    @Type(() => OrderItemDto)
    products?: OrderItemDto[];

    @IsOptional()
    @IsObject()
    @ValidateNested()
    @Type(() => ShippingAddressDto)
    shippingAddress?: ShippingAddressDto;

    @IsOptional()
    @IsString()
    @MaxLength(100)
    city?: string;

    @IsOptional()
    @IsString()
    @MaxLength(30)
    phone?: string;

    @IsOptional()
    @IsString()
    @MaxLength(64)
    couponCode?: string;
}
