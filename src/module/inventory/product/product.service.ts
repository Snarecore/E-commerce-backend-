import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { UploadMulterFile } from '../../space-module/space-service';
import { SpaceService } from '../../space-module/space-service/space.service';
import { ResponseUtils, ApiResponse } from '../../../utils/response.utils';
import { ProductRepository } from './product.repository';
import { CreateProductDto } from './dto/create-product.dto';
import { ProductInterface } from './type/product.type';
import { Product } from './entities/product.entity';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductImageGalleryRepository } from '../product-image-gallery/product-image-gallery.repository';
import { ProductImageGallery } from '../product-image-gallery/entities/product-image-gallery.entity';
import { Between, DataSource, EntityManager, EntityTarget, FindOptionsOrder, ILike, In, LessThanOrEqual, MoreThan, MoreThanOrEqual } from 'typeorm';
import { ProductFilter } from './type/product-filter.type';
import { ProductFilterDto } from './dto/product-filter.dto';
import { UpdateProductStatusDto } from './dto/update-product-status.dto';
import { Optional } from '@nestjs/common';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/constants/audit-action.enum';
import { AuditModule } from '../../audit-log/constants/audit-module.enum';
import { AuditTargetType } from '../../audit-log/constants/audit-target-type.enum';
import { sanitizeRichText } from '../../../utils/html-sanitizer.util';
import { UniqueCodeGeneratorService } from '../../unique-code-generator/unique-code-generator.service';
import { MainCategory } from '../main-category/entities/main-category.entity';
import { FirstCategory } from '../first-category/entities/first-category.entity';
import { SecondCategory } from '../second-category/entities/second-category.entity';
import { resolvePagination } from '../../../utils/pagination.util';
import { planCatalogSizeEdit } from './stock/catalog-size-edit';
import {
    buildEffectivePriceSql,
    MegaDiscountState,
    resolveProductPricingBreakdown,
    roundMoney,
    roundSignedMoney
} from '../../../utils/pricing-resolver.util';
import { MegaDiscount } from '../../setting/mega-discount/entities/mega-discount.entity';
import { SINGLETON_MEGA_DISCOUNT_ID } from '../../setting/mega-discount/mega-discount.repository';

@Injectable()
export class ProductService {
    private readonly logger = new Logger(ProductService.name);

    static computeStockMetrics(product: { quantity?: number; sizeStock?: any; quantityAlert?: number }): {
        totalStock: number;
        stockStatus: 'OUT_OF_STOCK' | 'LOW_STOCK' | 'IN_STOCK';
        isOutOfStock: boolean;
        isLowStock: boolean;
    } {
        let total = Number(product?.quantity) || 0;
        if (product?.sizeStock && typeof product.sizeStock === 'object') {
            const sizeValues = Object.values(product.sizeStock);
            if (sizeValues.length > 0) {
                total = Number(sizeValues.reduce((sum: number, q: any) => sum + (Number(q) || 0), 0));
            }
        }
        const alertThreshold = Number(product?.quantityAlert ?? 5);
        let stockStatus: 'OUT_OF_STOCK' | 'LOW_STOCK' | 'IN_STOCK' = 'IN_STOCK';
        if (total <= 0) {
            stockStatus = 'OUT_OF_STOCK';
        } else if (total <= alertThreshold) {
            stockStatus = 'LOW_STOCK';
        }

        return {
            totalStock: total,
            stockStatus,
            isOutOfStock: stockStatus === 'OUT_OF_STOCK',
            isLowStock: stockStatus === 'LOW_STOCK'
        };
    }

    private async getActiveMegaDiscountState(): Promise<MegaDiscountState | null> {
        try {
            const repo = this.dataSource?.getRepository?.(MegaDiscount);
            if (!repo) return null;
            const record = await repo.findOne({ where: { id: SINGLETON_MEGA_DISCOUNT_ID } });
            if (!record) return null;
            return {
                isActive: Boolean(record.isActive),
                discountPercentage: Number(record.discountPercentage) || 0
            };
        } catch (error) {
            this.logger.error(
                `Failed to load active MegaDiscount state: ${error instanceof Error ? error.message : String(error)}`
            );
            throw new HttpException(
                'Pricing is temporarily unavailable. Please try again.',
                HttpStatus.SERVICE_UNAVAILABLE
            );
        }
    }

    private static computeAdminProfitMetrics(sellingPrice: number, cost: number | null | undefined) {
        const hasCost = cost !== null && cost !== undefined && Number.isFinite(Number(cost)) && Number(cost) > 0;
        const unitCost = hasCost ? roundMoney(Number(cost)) : null;
        const estimatedGrossProfit = unitCost !== null ? roundSignedMoney(sellingPrice - unitCost) : null;
        const grossMarginPercent =
            unitCost !== null && sellingPrice > 0
                ? roundSignedMoney(((sellingPrice - unitCost) / sellingPrice) * 100)
                : null;
        return {
            estimatedGrossProfit,
            grossMarginPercent,
            isLoss: estimatedGrossProfit !== null ? estimatedGrossProfit < 0 : false
        };
    }

    constructor(
        private readonly spaceService: SpaceService,
        private readonly repository: ProductRepository,
        private readonly productImageGalleryRepository: ProductImageGalleryRepository,
        private readonly dataSource: DataSource,
        private readonly uniqueCodeGeneratorService: UniqueCodeGeneratorService,
        @Optional() private readonly auditLogService?: AuditLogService
    ) {}

    /**
     * Server-owned catalogue fields, applied on create and update alike:
     * - description/summary are sanitised (they are rendered as HTML on the storefront and admin);
     * - category names come from the category tables, never from the request;
     * - the SKU is generated when missing and must be unique.
     */
    private async prepareCatalogFields(dto: CreateProductDto | UpdateProductDto, productId?: string): Promise<void> {
        if (dto.description !== undefined) dto.description = sanitizeRichText(dto.description) ?? undefined;
        if (dto.summary !== undefined) dto.summary = sanitizeRichText(dto.summary) ?? undefined;

        const categories: Array<[keyof CreateProductDto, keyof CreateProductDto, EntityTarget<{ id: string; name: string }>, string]> = [
            ['mainCategoryId', 'mainCategoryName', MainCategory, 'Main category'],
            ['firstCategoryId', 'firstCategoryName', FirstCategory, 'First category'],
            ['secondCategoryId', 'secondCategoryName', SecondCategory, 'Second category'],
        ];
        for (const [idField, nameField, entity, label] of categories) {
            const id = dto[idField] as string | undefined;
            if (!id) continue;
            const category = await this.dataSource.getRepository(entity).findOne({ where: { id } as never, select: ['id', 'name'] as never });
            if (!category) throw new HttpException(`${label} "${id}" does not exist.`, HttpStatus.BAD_REQUEST);
            (dto as Record<string, unknown>)[nameField] = category.name;
        }

        const requestedSku = dto.sku?.trim();
        if (!requestedSku) {
            if (!productId) dto.sku = await this.uniqueCodeGeneratorService.getUniqueProductCode();
            else delete dto.sku;
            return;
        }
        dto.sku = requestedSku;
        const clash = await this.dataSource
            .getRepository(Product)
            .createQueryBuilder('product')
            .where('product.sku = :sku', { sku: requestedSku })
            .andWhere(productId ? 'product.id <> :productId' : '1 = 1', { productId })
            // Deleted products still hold their SKU (the DB index is unique across all rows)
            .withDeleted()
            .getOne();
        if (clash) throw new HttpException(`SKU "${requestedSku}" is already used by "${clash.name}".`, HttpStatus.CONFLICT);
    }

    async create(
        dto: CreateProductDto,
        files: {
            featuredImage?: UploadMulterFile;
            productImages?: UploadMulterFile[];
            fileUrl?: UploadMulterFile;
        },
        userData: any
    ): Promise<ApiResponse<ProductInterface>> {
        try {
            await this.prepareCatalogFields(dto);
            const slug = await this.generateUniqueSlug(dto.name);
            dto.slug = slug;

            if (dto.sizeStock && typeof dto.sizeStock === 'object') {
                const totalQty = Object.values(dto.sizeStock).reduce((sum, q) => sum + (Number(q) || 0), 0);
                dto.quantity = totalQty;
                if (!dto.sizesString) {
                    dto.sizesString = Object.keys(dto.sizeStock).join(',');
                }
            }

            let featuredImagePromise: Promise<string | undefined> = Promise.resolve(undefined);
            if (files?.featuredImage?.[0]) {
                featuredImagePromise = this.spaceService.uploadFile(files.featuredImage[0], 'product');
            }

            let fileUrlPromise: Promise<string | undefined> = Promise.resolve(undefined);
            if (files?.fileUrl?.[0]) {
                fileUrlPromise = this.spaceService.uploadFile(files.fileUrl[0], 'product');
            }

            const galleryPromise: Promise<(string | undefined)[]> = files?.productImages?.length
                ? Promise.all(files.productImages.map((image) => this.spaceService.uploadFile(image, 'product')))
                : Promise.resolve([]);

            // Uploads run before the transaction so no DB lock is held during network I/O.
            const [uploadedFeaturedImage, uploadedFileUrl, uploadedGallery] = await Promise.all([
                featuredImagePromise,
                fileUrlPromise,
                galleryPromise
            ]);

            if (uploadedFeaturedImage) dto.featuredImage = uploadedFeaturedImage;
            if (uploadedFileUrl) dto.fileUrl = uploadedFileUrl;
            const galleryUrls = uploadedGallery.filter((url): url is string => Boolean(url));

            // Product and its gallery are written together: either both exist or neither does.
            const output = await this.dataSource.transaction(async (manager) => {
                const now = new Date();
                const product = await manager.save(
                    manager.create(Product, { ...dto, slug, isApprove: true, status: true, createdAt: now, updatedAt: now } as any)
                ) as unknown as Product;
                if (galleryUrls.length > 0) {
                    await manager.insert(
                        ProductImageGallery,
                        galleryUrls.map((imageUrl) => ({ productId: product.id, imageUrl, createdAt: now, updatedAt: now }))
                    );
                }
                return product;
            });

            if (this.auditLogService && output) {
                this.auditLogService.createAsyncLog({
                    actorId: userData?.id || null,
                    actorName: userData?.name || null,
                    actorEmail: userData?.email || null,
                    actorRole: userData?.role || 'admin',
                    action: AuditAction.PRODUCT_CREATED,
                    module: AuditModule.PRODUCT,
                    targetId: output.id,
                    targetType: AuditTargetType.PRODUCT,
                    status: 'SUCCESS',
                    changes: {
                        type: 'SNAPSHOT',
                        before: null,
                        after: {
                            name: output.name,
                            price: output.price,
                            quantity: output.quantity,
                            sku: output.sku
                        }
                    }
                });
            }

            return ResponseUtils.successResponseHandler(201, 'Data saved successfully.', 'data', output);
        } catch (error: unknown) {
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    async findAll(
        dto: ProductFilterDto
    ): Promise<ApiResponse<{ data: ProductInterface[]; total: number; page: number; limit: number; pageCount: number; }>> {
        try {
            const { page, limit, skip } = resolvePagination(dto.page, dto.limit);

            const qb = this.repository.createQueryBuilder('product')
                .where('product.isDeleted = false')
                .andWhere('product.status = true')
                .andWhere('product.isApprove = true');

            if (dto.searchKeyword) {
                qb.andWhere('product.name LIKE :searchKeyword', { searchKeyword: `%${dto.searchKeyword}%` });
            }

            if (dto.mainCategoryId) {
                qb.andWhere('product.mainCategoryId = :mainCategoryId', { mainCategoryId: dto.mainCategoryId });
            }

            if (dto.firstCategoryId) {
                qb.andWhere('product.firstCategoryId = :firstCategoryId', { firstCategoryId: dto.firstCategoryId });
            }

            if (dto.secondCategoryId) {
                qb.andWhere('product.secondCategoryId = :secondCategoryId', { secondCategoryId: dto.secondCategoryId });
            }

            if (dto.inStockOnly) {
                qb.andWhere('product.quantity > 0');
            }

            if (dto.discountOnly) {
                qb.andWhere('product.discountAmount > 0');
            }

            const megaDiscount = await this.getActiveMegaDiscountState();
            const { sql: effectivePriceSql, params: effectivePriceParams } = buildEffectivePriceSql('product', megaDiscount);
            if (Object.keys(effectivePriceParams).length > 0) {
                qb.setParameters(effectivePriceParams);
            }

            const minP = (dto.minPrice !== undefined && !isNaN(Number(dto.minPrice))) ? Number(dto.minPrice) : undefined;
            const maxP = (dto.maxPrice !== undefined && !isNaN(Number(dto.maxPrice))) ? Number(dto.maxPrice) : undefined;

            if (minP !== undefined && maxP !== undefined) {
                qb.andWhere(`${effectivePriceSql} >= :minP AND ${effectivePriceSql} <= :maxP`, { minP, maxP });
            } else if (minP !== undefined) {
                qb.andWhere(`${effectivePriceSql} >= :minP`, { minP });
            } else if (maxP !== undefined) {
                qb.andWhere(`${effectivePriceSql} <= :maxP`, { maxP });
            }

            if (dto.sortBy === 'price_asc') {
                qb.addSelect(effectivePriceSql, 'effective_price');
                qb.orderBy('effective_price', 'ASC');
            } else if (dto.sortBy === 'price_desc') {
                qb.addSelect(effectivePriceSql, 'effective_price');
                qb.orderBy('effective_price', 'DESC');
            } else if (dto.sortBy === 'name_asc') {
                qb.orderBy('product.name', 'ASC');
            } else if (dto.sortBy === 'name_desc') {
                qb.orderBy('product.name', 'DESC');
            } else {
                qb.orderBy('product.createdAt', 'DESC').addOrderBy('product.id', 'DESC');
            }

            qb.skip(skip).take(limit);

            const [products, total] = await qb.getManyAndCount();
            const pageCount = Math.ceil(total / limit);

            const result = {
                data: products,
                total,
                page,
                limit,
                pageCount
            };

            const productIds = (result?.data ?? []).map((p) => p.id);
            const allImages = productIds.length > 0
                ? await this.productImageGalleryRepository.findAll({ productId: In(productIds) })
                : [];

            const imagesByProductMap = new Map<string, any[]>();
            for (const img of allImages) {
                const list = imagesByProductMap.get(img.productId) || [];
                list.push(img);
                imagesByProductMap.set(img.productId, list);
            }

            const enrichedData = (result?.data ?? []).map((product) => {
                const stockMetrics = ProductService.computeStockMetrics(product);
                const pricing = resolveProductPricingBreakdown(product, megaDiscount);
                const item = {
                    ...product,
                    ...stockMetrics,
                    sellingPrice: pricing.sellingPrice,
                    pricing,
                    productImages: imagesByProductMap.get(product.id) || []
                };
                delete (item as any).cost;
                return item;
            });

            const payload = {
                data: enrichedData,
                total: result.total,
                page: result.page,
                limit: result.limit,
                pageCount: result.pageCount,
            };

            return ResponseUtils.successResponseHandler(
                200,
                'Data retrieved successfully.',
                'data',
                payload
            );
        } catch (error: unknown) {
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    async findAllForAdmin(
        dto: ProductFilterDto
    ): Promise<ApiResponse<{ data: ProductInterface[]; total: number; page: number; limit: number; pageCount: number; }>> {
        try {
            let query: ProductFilter = {};
            if (dto.searchKeyword) {
                query.name = ILike(`%${dto.searchKeyword}%`);
            }

            if (dto.sku) {
                query.sku = ILike(`%${dto.sku}%`);
            }

            if (typeof dto.isActive === 'boolean') {
                query.status = dto.isActive;
            }

            if (typeof dto.isApprove === 'boolean') {
                query.isApprove = dto.isApprove;
            }

            if (dto.startDate && dto.endDate) {
                query.createdAt = Between(
                    new Date(`${dto.startDate.toISOString().split('T')[0]}T00:00:00.000Z`),
                    new Date(`${dto.endDate.toISOString().split('T')[0]}T23:59:59.999Z`)
                );
            } else if (dto.startDate) {
                query.createdAt = MoreThanOrEqual(
                    new Date(`${dto.startDate.toISOString().split('T')[0]}T00:00:00.000Z`)
                );
            } else if (dto.endDate) {
                query.createdAt = LessThanOrEqual(
                    new Date(`${dto.endDate.toISOString().split('T')[0]}T23:59:59.999Z`)
                );
            }

            if (dto.mainCategoryId) {
                query.mainCategoryId = dto.mainCategoryId;
            }

            if (dto.firstCategoryId) {
                query.firstCategoryId = dto.firstCategoryId;
            }

            if (dto.secondCategoryId) {
                query.secondCategoryId = dto.secondCategoryId;
            }

            const order: FindOptionsOrder<Product> = {
                createdAt: 'desc',
                id: 'desc'
            };

            const result = await this.repository.paginate({
                page: dto.page ? dto?.page : 1,
                limit: dto.limit ? dto?.limit : 10,
                query,
                order
            });

            // Fix: Batch fetch all product images in one IN query (Option B)
            const productIds = result?.data?.map(p => p.id) ?? [];
            const allImages = productIds.length > 0
                ? await this.productImageGalleryRepository.findAll({ productId: In(productIds) as any })
                : [];

            const imagesByProductId = new Map<string, typeof allImages>();
            for (const img of allImages) {
                const list = imagesByProductId.get(img.productId) ?? [];
                list.push(img);
                imagesByProductId.set(img.productId, list);
            }

            const megaDiscount = await this.getActiveMegaDiscountState();
            const enrichedData = result?.data?.map((product) => {
                const stockMetrics = ProductService.computeStockMetrics(product);
                const pricing = resolveProductPricingBreakdown(product, megaDiscount);
                const profitMetrics = ProductService.computeAdminProfitMetrics(pricing.sellingPrice, product.cost);
                return {
                    ...product,
                    ...stockMetrics,
                    sellingPrice: pricing.sellingPrice,
                    pricing,
                    ...profitMetrics,
                    productImages: imagesByProductId.get(product.id) ?? []
                };
            });

            const payload = {
                data: enrichedData,
                total: result.total,
                page: result.page,
                limit: result.limit,
                pageCount: result.pageCount
            };

            return ResponseUtils.successResponseHandler(200, 'Data retrieved successfully.', 'data', payload);
        } catch (error: unknown) {
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    async findOne(id: string): Promise<ApiResponse<ProductInterface>> {
        try {
            let data = await this.repository.findOne(id);
            if (!data) {
                throw new HttpException('Data not found!', HttpStatus.BAD_REQUEST);
            }

            const [productImages, megaDiscount] = await Promise.all([
                this.productImageGalleryRepository.findAll({
                    productId: id,
                }),
                this.getActiveMegaDiscountState()
            ]);

            const stockMetrics = ProductService.computeStockMetrics(data);
            const pricing = resolveProductPricingBreakdown(data, megaDiscount);
            const payload: ProductInterface = {
                ...data,
                ...stockMetrics,
                sellingPrice: pricing.sellingPrice,
                pricing,
                productImages,
            } as any;
            delete (payload as any).cost;

            return ResponseUtils.successResponseHandler(
                200,
                'Data retrieved successfully.',
                'data',
                payload
            );
        } catch (error: unknown) {
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    async findOneForAdmin(id: string): Promise<ApiResponse<ProductInterface>> {
        try {
            let data = await this.repository.findOne(id);
            if (!data) {
                throw new HttpException('Data not found!', HttpStatus.BAD_REQUEST);
            }

            const [productImages, megaDiscount] = await Promise.all([
                this.productImageGalleryRepository.findAll({
                    productId: id,
                }),
                this.getActiveMegaDiscountState()
            ]);

            const stockMetrics = ProductService.computeStockMetrics(data);
            const pricing = resolveProductPricingBreakdown(data, megaDiscount);
            const profitMetrics = ProductService.computeAdminProfitMetrics(pricing.sellingPrice, data.cost);
            const payload: ProductInterface = {
                ...data,
                ...stockMetrics,
                sellingPrice: pricing.sellingPrice,
                pricing,
                ...profitMetrics,
                productImages,
            } as any;

            return ResponseUtils.successResponseHandler(
                200,
                'Data retrieved successfully.',
                'data',
                payload
            );
        } catch (error: unknown) {
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    async update(
        id: string,
        dto: UpdateProductDto,
        files: {
            featuredImage?: UploadMulterFile;
            productImages?: UploadMulterFile[];
			fileUrl?: UploadMulterFile[];
        }
    ): Promise<ApiResponse<Product>> {
        try {
            const output = await this.repository.findOne(id);
            if (!output) {
                throw new HttpException('Data does not exist!', HttpStatus.BAD_REQUEST);
            }

            await this.prepareCatalogFields(dto, id);

            if (dto.name) {
                const slug = await this.generateUniqueSlug(dto.name, id);
                dto.slug = slug;
            }

            // Stock is never set by a catalogue edit (the form's numbers are stale); only the set of
            // offered sizes may change, applied to the row-locked current stock.
            const requestedStock = { quantity: dto.quantity, sizeStock: dto.sizeStock };
            const productIsSized = Boolean(output.sizeStock && typeof output.sizeStock === 'object') || dto.sizeStock !== undefined;
            delete dto.quantity;
            delete dto.sizeStock;
            if (productIsSized) delete dto.sizesString;

            let featuredImagePromise: Promise<string | undefined> = Promise.resolve(output.featuredImage);
            if (files?.featuredImage?.[0]) {
                featuredImagePromise = this.spaceService.uploadFile(files.featuredImage[0], 'product');
            }

            let fileUrlPromise: Promise<string | undefined> = Promise.resolve(output.fileUrl);
            if (files?.fileUrl?.[0]) {
                fileUrlPromise = this.spaceService.uploadFile(files.fileUrl[0], 'product');
            }

            let newProductImagesPromise: Promise<(string | undefined)[]> = Promise.resolve([]);
            if (files?.productImages?.length) {
                newProductImagesPromise = Promise.all(
                    files.productImages.map((file) => this.spaceService.uploadFile(file, 'product'))
                );
            }

            const [uploadedFeaturedImage, uploadedFileUrl, uploadedProductImages] = await Promise.all([
                featuredImagePromise,
                fileUrlPromise,
                newProductImagesPromise
            ]);

            dto.featuredImage = uploadedFeaturedImage || output.featuredImage;
            dto.fileUrl = uploadedFileUrl || output.fileUrl;

            const existingImages = dto.existingProductImages || [];
            const validNewProductImages = (uploadedProductImages || []).filter((url): url is string => Boolean(url));
            const finalProductImages = [...existingImages, ...validNewProductImages];

            const { existingProductImages, sizes, productImages, ...payload } = dto as any;
            if (!payload.vendorId || payload.vendorId === 'undefined' || payload.vendorId === 'null') {
                delete payload.vendorId;
            }
            if (!payload.vendorName || payload.vendorName === 'undefined' || payload.vendorName === 'null') {
                delete payload.vendorName;
            }

            // Size edit, gallery replacement and the product row commit together, so a failure
            // part-way can no longer leave the product without its images.
            const { staleStockIgnored } = await this.dataSource.transaction(async (manager) => {
                const sizeResult = await this.applyCatalogSizeEdit(manager, id, requestedStock);
                await manager.delete(ProductImageGallery, { productId: id });
                if (finalProductImages.length > 0) {
                    const now = new Date();
                    await manager.insert(
                        ProductImageGallery,
                        finalProductImages.map((imageUrl: string) => ({ productId: id, imageUrl, createdAt: now, updatedAt: now }))
                    );
                }
                await manager.update(Product, id, payload);
                return sizeResult;
            });

            const response = await this.repository.findOne(id);
            if (!response) {
                throw new HttpException(
                    'Something went wrong! Please try again.',
                    HttpStatus.INTERNAL_SERVER_ERROR
                );
            }

            if (this.auditLogService && response) {
                const changedFields: Record<string, { from: any; to: any }> = {};
                if (output.name !== response.name) changedFields['name'] = { from: output.name, to: response.name };
                if (output.price !== response.price) changedFields['price'] = { from: output.price, to: response.price };
                if (output.quantity !== response.quantity) changedFields['quantity'] = { from: output.quantity, to: response.quantity };

                this.auditLogService.createAsyncLog({
                    actorId: null,
                    actorName: null,
                    actorEmail: null,
                    actorRole: 'admin',
                    action: AuditAction.PRODUCT_UPDATED,
                    module: AuditModule.PRODUCT,
                    targetId: response.id,
                    targetType: AuditTargetType.PRODUCT,
                    status: 'SUCCESS',
                    changes: {
                        type: 'FIELD_DIFF',
                        changedFields: Object.keys(changedFields).length > 0 ? changedFields : {
                            updatedAt: { from: output.updatedAt, to: response.updatedAt }
                        }
                    }
                });
            }

            const message = staleStockIgnored
                ? 'Product updated. Stock quantities were not changed: use Stock Adjustment to change stock.'
                : 'Data updated successfully.';
            return ResponseUtils.successResponseHandler(200, message, 'data', response);
        } catch (error: unknown) {
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

    /**
     * Applies a change to the offered sizes under a row lock, from the stock as it is now (never
     * from the edit form's copy). See planCatalogSizeEdit for the rules.
     */
    private async applyCatalogSizeEdit(
        manager: EntityManager,
        id: string,
        requested: { quantity?: unknown; sizeStock?: unknown }
    ): Promise<{ staleStockIgnored: boolean }> {
        const locked = await manager.findOne(Product, { where: { id }, lock: { mode: 'pessimistic_write' } });
        if (!locked) throw new HttpException('Data does not exist!', HttpStatus.BAD_REQUEST);
        const plan = planCatalogSizeEdit({ quantity: locked.quantity, sizeStock: locked.sizeStock }, requested);
        if (plan.sizeStock !== undefined) {
            await manager.update(Product, id, { sizeStock: plan.sizeStock, sizesString: plan.sizesString as any });
        }
        return { staleStockIgnored: plan.staleStockIgnored };
    }

    async updateProductStaus(id: string, dto: UpdateProductStatusDto): Promise<ApiResponse<Product>> {
        try {
            const response = await this.repository.update(id , dto);
            if (!response) {
                throw new HttpException(
                    'Something went wrong! Please try again.',
                    HttpStatus.INTERNAL_SERVER_ERROR
                );
            }
            return ResponseUtils.successResponseHandler(200, 'Data updated successfully.', 'data', response);
        } catch (error) {
            throw new HttpException(
                error instanceof Error ? error.message : 'Internal Server Error',
                HttpStatus.INTERNAL_SERVER_ERROR
            );
        }
    }

    async remove(id: string): Promise<ApiResponse<boolean>> {
        try {
            const output = await this.repository.findOne(id);
            if (!output) {
                throw new HttpException('Data not found!', HttpStatus.BAD_REQUEST);
            }
            const response = await this.repository.softDelete(id);
            const result = response !== null;
            return ResponseUtils.deleteResponseHandler(200, 'Data deleted successfully.', result);
        } catch (error: unknown) {
            // HttpExceptions keep their status; anything else is logged and masked by the global filter
            throw error;
        }
    }

            private async generateUniqueSlug(name: string, currentId?: string): Promise<string> {
        const baseSlug = name
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9\s-]/g, '')
            .replace(/\s+/g, '-')
            .replace(/-+/g, '-');

        if (!baseSlug) {
            return 'product-' + Date.now();
        }

        const qb = this.repository.createQueryBuilder('product')
            .where('(product.slug = :baseSlug OR product.slug LIKE :pattern)', {
                baseSlug,
                pattern: baseSlug + '-%'
            })
            .andWhere('product.isDeleted = false');

        if (currentId) {
            qb.andWhere('product.id != :currentId', { currentId });
        }

        const existingProducts = await qb.select(['product.slug']).getMany();
        if (existingProducts.length === 0) {
            return baseSlug;
        }

        const slugSet = new Set(existingProducts.map(p => p.slug));
        if (!slugSet.has(baseSlug)) {
            return baseSlug;
        }

        let counter = 2;
        while (slugSet.has(baseSlug + '-' + counter)) {
            counter++;
        }
        return baseSlug + '-' + counter;
    }
}
