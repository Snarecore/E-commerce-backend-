import { Controller, Get, Post, Body, Param, Delete, UseGuards, Req, Query, Patch, ParseUUIDPipe } from '@nestjs/common';
import { CONFIG } from '../../../utils/config';
import { ApiResponse } from '../../../utils/response.utils';
import { ProductReviewService } from './product-review.service';
import { CreateProductReviewDto } from './dto/create-product-review.dto';
import { ProductReviewInterface, ProductReviewResponse } from './type/product-review.type';
import { ProductReview } from './entities/product-review.entity';
import { JwtAuthGuard } from '../../../guards/jwt-auth.guard';
import { RolesGuard } from '../../../guards/role.guard';
import { Roles } from '../../../decorators/role.decorator';
import { Role } from '../../../enums/role.enum';
import { Request } from 'express';
import { ProductReviewFilterDto } from './dto/product-review-filter.dto';
import { UpdateProductReviewStatusDto } from './dto/update-product-review-status.dto';
import { Public } from '../../../decorators/public.decorator';
import { PermissionModule } from '../../../decorators/permission.decorator';

@PermissionModule('product_review')
@Controller({ path: "product-review", version: CONFIG.API_VERSION })
export class ProductReviewController {
	constructor(private readonly service: ProductReviewService) { }

	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.CUSTOMER)
	@Post()
	async create(@Body() dto: CreateProductReviewDto, @Req() req: Request): Promise<ApiResponse<ProductReviewInterface>> {
		return await this.service.create(dto, req?.user);
	}

	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.ADMIN)
	@Get()
	async findAll(
		@Query() dto: ProductReviewFilterDto,
		@Req() req: Request
	): Promise<ApiResponse<{ data: ProductReviewInterface[]; total: number; page: number; limit: number; pageCount: number; }>> {
		return await this.service.findAll(dto, req?.user);
	}

	@Public()
	@Get('/comment/:id')
	async findAllforCustomer(
		@Query() dto: ProductReviewFilterDto,
		@Param('id', ParseUUIDPipe) id: string
	): Promise<ApiResponse<{ data: ProductReviewInterface[]; total: number; page: number; limit: number; pageCount: number; }>> {
		return await this.service.findAllforCustomer(dto, id);
	}

	@Roles(Role.CUSTOMER)
	@Get(':id')
	async findOne(@Param('id', ParseUUIDPipe) id: string): Promise<ApiResponse<ProductReviewResponse>> {
		return await this.service.findOne(id);
	}

	@UseGuards(JwtAuthGuard, RolesGuard)
	@Roles(Role.ADMIN)
	@Delete(':id')
	async remove(@Param('id', ParseUUIDPipe) id: string): Promise<ApiResponse<boolean>> {
		return await this.service.remove(id);
	}

	// @UseGuards(JwtAuthGuard, RolesGuard)
	// @Roles(Role.VENDOR)
	// @Patch('update-approval-status')
	// async updateApprovalStatus(
	// 	@Body() dto: UpdateProductReviewStatusDto,
	// 	@Req() req: Request
	// ): Promise<ApiResponse<ProductReviewInterface>> {
	// 	return await this.service.updateApprovalStatus(dto, req.user);
	// }
}
