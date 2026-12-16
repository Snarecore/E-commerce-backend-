import { Controller, Get, Post, Body, Patch, Param, Query, UseGuards, Req, Headers, ParseUUIDPipe } from '@nestjs/common';
import { CONFIG } from '../../utils/config';
import { ApiResponse } from '../../utils/response.utils';
import { CreateOrdersDto } from './dto/create-order.dto';
import { OrderPreviewDto } from './dto/order-preview.dto';
import { OrdersInterface } from './type/order.type';
import { Orders } from './entity/order.entity';
import { OrdersFilterDto } from './dto/order-filter.dto';
import { OrdersService } from './order.service';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { UpdateCourierDto } from './dto/update-courier.dto';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../guards/optional-jwt-auth.guard';
import { RolesGuard } from '../../guards/role.guard';
import { Roles } from '../../decorators/role.decorator';
import { Role } from '../../enums/role.enum';
import { Public } from '../../decorators/public.decorator';
import { Request } from 'express';
import { GUEST_ORDER_TOKEN_HEADER } from './utils/order-access.policy';
import { PermissionModule, RequirePermission } from '../../decorators/permission.decorator';
import { CancelOrderDto } from './dto/cancel-order.dto';
import { OrderStatus } from '../../enums/order-status.enum';
import { getClientIp } from '../../utils/request-ip.util';

@PermissionModule('orders')
@Controller({ path: 'orders', version: CONFIG.API_VERSION })
export class OrdersController {
	constructor(private readonly service: OrdersService) {}

	// Guest or signed-in. The owner comes only from a verified token, never from the body.
	@Public()
	@UseGuards(OptionalJwtAuthGuard)
	@Post('preview')
	async preview(
		@Body() dto: OrderPreviewDto,
		@Req() req: Request
	): Promise<ApiResponse<any>> {
		// The owner comes only from the verified token, never from the body
		return await this.service.calculateOrderPreview({ ...dto, userId: (req.user as any)?.id ?? undefined });
	}

	@Public()
	@UseGuards(OptionalJwtAuthGuard)
	@Post()
	async create(
		@Body() dto: CreateOrdersDto,
		@Req() req: Request
	): Promise<ApiResponse<OrdersInterface>> {
		return await this.service.create(dto, (req.user as any)?.id ?? null, { clientIp: getClientIp(req) });
	}

	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.ADMIN)
	@Get()
	async findAll(
		@Query() dto: OrdersFilterDto
	): Promise<ApiResponse<{ data: OrdersInterface[]; total: number; page: number; limit: number; pageCount: number }>> {
		return await this.service.findAll(dto);
	}

	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.CUSTOMER)
	@Get('/customer-order')
	async findCustomerOrderList(
		@Query() dto: OrdersFilterDto,
		@Req() req: Request
	): Promise<ApiResponse<{ data: OrdersInterface[]; total: number; page: number; limit: number; pageCount: number; statusCounts?: Record<string, number> }>> {
		return await this.service.findCustomerOrderList(dto, req?.user);
	}

	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.ADMIN)
	@Patch(':id/status')
	async updateOrderStatus(
		@Param('id') id: string,
		@Body() dto: UpdateOrderStatusDto,
		@Req() req: Request
	): Promise<ApiResponse<Orders>> {
		// Cancelling goes through the cancellation service, which checks the gateways before
		// releasing an unpaid order's stock and queues a refund for a paid one.
		if (dto.newStatus === OrderStatus.CANCELLED) {
			return (await this.service.cancelOrder(id, req.user as any, null, dto.note)) as unknown as ApiResponse<Orders>;
		}
		// @ts-ignore
		return await this.service.updateOrderStatus(id, dto, req?.user);
	}

	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.ADMIN)
	@Patch(':id/courier')
	async updateCourierInfo(
		@Param('id') id: string,
		@Body() dto: UpdateCourierDto
	): Promise<ApiResponse<Orders>> {
		return await this.service.updateCourierInfo(id, dto);
	}

	@Public()
	@Get('track')
	async trackOrder(
		@Query('orderId') orderId: string,
		@Query('phone') phone: string
	): Promise<ApiResponse<any>> {
		return await this.service.trackOrder(orderId, phone);
	}

	// Admin, the owning customer, or a guest holding the order's signed token (see order-access.policy)
	@Public()
	@UseGuards(OptionalJwtAuthGuard)
	@Get(':id')
	async findOne(
		@Param('id') id: string,
		@Headers(GUEST_ORDER_TOKEN_HEADER) guestToken: string | undefined,
		@Req() req: Request
	): Promise<ApiResponse<any>> {
		return await this.service.findOne(id, req.user, guestToken);
	}

	// Same access rule as GET :id — admin, owner, or a guest with the order's signed token;
	// enforced in the service by resolveOrderAccess, so guests must not be stopped by the JWT guard.
	@Public()
	@UseGuards(OptionalJwtAuthGuard)
	@Post(':id/restore-cart')
	async restoreCart(
		@Param('id') id: string,
		@Headers(GUEST_ORDER_TOKEN_HEADER) guestToken: string,
		@Req() req: any
	): Promise<ApiResponse<any>> {
		return await this.service.generateCartRestorePayload(id, req?.user, guestToken);
	}

	/**
	 * Cancel an order: admins (orders:update, checked in the service), the owning customer, or a
	 * guest holding the order's signed token. Unpaid orders are cancelled only after the gateways
	 * confirm no money was taken; paid orders (admins only) are cancelled with a refund queued.
	 */
	@Public()
	@UseGuards(OptionalJwtAuthGuard)
	@Post(':id/cancel')
	async cancel(
		@Param('id') id: string,
		@Body() dto: CancelOrderDto,
		@Headers(GUEST_ORDER_TOKEN_HEADER) guestToken: string | undefined,
		@Req() req: Request
	) {
		return await this.service.cancelOrder(id, req.user as any, guestToken, dto.reason);
	}

	/**
	 * Confirm an order within its 48-hour window: the owning customer or a guest with the order's
	 * signed token (COD), or an admin after a phone call (orders:update, checked in the service).
	 */
	@Public()
	@UseGuards(OptionalJwtAuthGuard)
	@Post(':id/confirm')
	async confirm(
		@Param('id') id: string,
		@Headers(GUEST_ORDER_TOKEN_HEADER) guestToken: string | undefined,
		@Req() req: Request
	) {
		return await this.service.confirmOrder(id, req.user as any, guestToken);
	}

	// Orders are never deleted: finished orders are archived (hidden from the default list).
	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.ADMIN)
	@RequirePermission('orders:update')
	@Post(':id/archive')
	async archive(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request) {
		return await this.service.archiveOrder(id, req.user);
	}

	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.ADMIN)
	@RequirePermission('orders:update')
	@Post(':id/unarchive')
	async unarchive(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request) {
		return await this.service.unarchiveOrder(id, req.user);
	}
}
