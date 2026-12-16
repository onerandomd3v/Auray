import { BadRequestException, Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, Query, Req, UploadedFile, UseGuards, ValidationPipe, type Type } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { UseInterceptors } from "@nestjs/common";
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from "class-validator";
import { CatalogueService } from "./catalogue.service.js";
import { CatalogueOwnerGuard, getCatalogueOwnerPrincipal } from "./owner-auth.js";
import { ApiExceptionFilter } from "../http/api-exception.filter.js";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";
import { ProductMediaService } from "./product-media.service.js";

class CreateCategoryDto {
  @IsString() @MinLength(1) @MaxLength(160) name!: string;
  @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(160) slug!: string;
  @IsOptional() @IsString() description?: string | null;
  @IsOptional() @IsUUID("all") parentId?: string | null;
  @IsOptional() @IsInt() @Min(-2_147_483_648) @Max(2_147_483_647) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class UpdateCategoryDto {
  @IsOptional() @IsInt() @Min(1) @Max(2_147_483_647) expectedRevision?: number;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(160) name?: string;
  @IsOptional() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(160) slug?: string;
  @IsOptional() @IsString() description?: string | null;
  @IsOptional() @IsUUID("all") parentId?: string | null;
  @IsOptional() @IsInt() @Min(-2_147_483_648) @Max(2_147_483_647) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class CreateProductDto {
  @IsUUID("all") categoryId!: string;
  @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(180) slug!: string;
  @IsString() @MinLength(1) @MaxLength(240) name!: string;
  @IsOptional() @IsString() description?: string | null;
}
class UpdateProductDto {
  @IsOptional() @IsInt() @Min(1) @Max(2_147_483_647) expectedRevision?: number;
  @IsOptional() @IsUUID("all") categoryId?: string;
  @IsOptional() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(180) slug?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(240) name?: string;
  @IsOptional() @IsString() description?: string | null;
}
class ProductStatusDto {
  @IsString() @IsIn(["draft","published","archived"]) status!: string;
  @IsOptional() @IsInt() @Min(1) @Max(2_147_483_647) expectedRevision?: number;
  @IsOptional() @IsString() @IsIn(["draft","published","archived"]) expectedStatus?: string;
}
class CreateVariantDto {
  @IsOptional() @IsInt() @Min(1) @Max(2_147_483_647) expectedProductRevision?: number;
  @IsString() @MinLength(1) @MaxLength(100) sku!: string;
  @IsString() @MinLength(1) @MaxLength(80) size!: string;
  @IsString() @MinLength(1) @MaxLength(100) color!: string;
  @IsOptional() @IsString() @MaxLength(16) colorCode?: string | null;
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) priceKobo!: number;
}
class UpdateVariantDto {
  @IsOptional() @IsInt() @Min(1) @Max(2_147_483_647) expectedRevision?: number;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) sku?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) size?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) color?: string;
  @IsOptional() @IsString() @MaxLength(16) colorCode?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) priceKobo?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(2_147_483_647) onHand?: number;
}

// `expectedType` makes DTO validation explicit when tsx does not emit
// design:paramtypes metadata for decorated controller parameters.
function dtoBody(expectedType: Type<unknown>): ValidationPipe {
  return new ValidationPipe({
    expectedType,
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    transformOptions: { enableImplicitConversion: false },
    exceptionFactory: (errors) => ApiExceptionFilter.validationException(errors),
  });
}

@Controller("catalog")
export class CatalogueController {
  constructor(@Inject(CatalogueService) private readonly catalogue: CatalogueService) {}

  @Get("categories")
  async categories(@Query() query: unknown) {
    const result=await this.catalogue.categoriesPublic(parseCatalogueQuery(query,["limit","cursor"]));
    return { data: result.data, meta: { nextCursor: result.nextCursor } };
  }

  @Get("products")
  async products(@Query() query: unknown) {
    const parsed = parseCatalogueQuery(query,["limit","cursor","q","category","size","color","inStock","sort"]);
    const result = await this.catalogue.productsPublic(parsed);
    return { data: result.data, meta: { nextCursor: result.nextCursor } };
  }

  @Get("products/:slug")
  async product(@Param("slug") slug: string) { return { data: await this.catalogue.productPublic(slug) }; }
}

@Controller("admin/catalog")
@UseGuards(AdminBffGuard, CatalogueOwnerGuard)
export class AdminCatalogueController {
  constructor(@Inject(CatalogueService) private readonly catalogue: CatalogueService, @Inject(ProductMediaService) private readonly media: ProductMediaService) {}

  @Get("categories") async categories() { return { data: await this.catalogue.adminCategories() }; }
  @Get("categories/:id/subcategories") async subcategories(@Param("id") id: string) { return { data: await this.catalogue.adminSubcategories(requirePathUuid(id)) }; }
  @Post("categories") async createCategory(@Body(dtoBody(CreateCategoryDto)) body: CreateCategoryDto) { return { data: await this.catalogue.adminCategoryCreate(bodyRecord(body)) }; }
  @Get("categories/:id") async category(@Param("id") id: string) { requirePathUuid(id); return { data: await this.catalogue.adminCategory(id) }; }
  @Put("categories/:id") async updateCategory(@Param("id") id: string,@Body(dtoBody(UpdateCategoryDto)) body: UpdateCategoryDto) { const { expectedRevision, ...patch } = body; return { data: await this.catalogue.adminCategoryUpdate(requirePathUuid(id),bodyRecord(patch),expectedRevision) }; }
  @Delete("categories/:id") async deleteCategory(@Param("id") id: string, @Req() request: object) { const principal = getCatalogueOwnerPrincipal(request); if (!principal) throw new BadRequestException(); await this.catalogue.adminCategoryDelete(requirePathUuid(id), principal.ownerId); return { data: { deleted: true } }; }

  @Get("products") async products(@Query() query:unknown) { const result=await this.catalogue.adminProducts(parseCatalogueQuery(query,["limit","cursor","q","categoryId","status"])); return { data:result.data,meta:{nextCursor:result.nextCursor} }; }
  @Post("products") async createProduct(@Body(dtoBody(CreateProductDto)) body: CreateProductDto) { return { data: await this.catalogue.adminProductCreate(bodyRecord(body)) }; }
  @Get("products/:id") async product(@Param("id") id: string) { requirePathUuid(id); return { data: await this.catalogue.adminProduct(id) }; }
  @Put("products/:id") async updateProduct(@Param("id") id: string,@Body(dtoBody(UpdateProductDto)) body: UpdateProductDto) { const { expectedRevision, ...patch } = body; return { data: await this.catalogue.adminProductUpdate(requirePathUuid(id),bodyRecord(patch),expectedRevision) }; }
  @Delete("products/:id") async deleteProduct(@Param("id") id: string, @Req() request: object) {
    const principal = getCatalogueOwnerPrincipal(request); if (!principal) throw new BadRequestException();
    const productId = requirePathUuid(id);
    await this.catalogue.prepareProductDeletion(productId, principal.ownerId);
    await this.media.deleteForProduct(productId);
    await this.catalogue.finishProductDeletion(productId, principal.ownerId);
    return { data: { deleted: true } };
  }
  @Patch("products/:id/status") async productStatus(@Param("id") id: string,@Body(dtoBody(ProductStatusDto)) body: ProductStatusDto) { return { data: await this.catalogue.adminProductStatus(requirePathUuid(id),body.status,body.expectedRevision,body.expectedStatus) }; }

  @Get("products/:productId/variants") async variants(@Param("productId") id: string) { return { data: await this.catalogue.adminVariants(requirePathUuid(id)) }; }
  @Get("products/:productId/media") async productMedia(@Param("productId") id: string) { return { data: await this.media.list(requirePathUuid(id)) }; }
  @Post("products/:productId/media") @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }))
  async uploadProductMedia(@Param("productId") id: string, @UploadedFile() file: { buffer: Buffer; size: number; mimetype: string } | undefined, @Body() body: { altText?: unknown }) {
    if (!file) throw new BadRequestException("IMAGE_FILE_REQUIRED");
    return { data: await this.media.upload(requirePathUuid(id), file, body?.altText) };
  }
  @Put("media/:id") async updateProductMedia(@Param("id") id: string, @Body() body: { altText?: unknown; position?: unknown }) { return { data: await this.media.update(requirePathUuid(id), body) }; }
  @Delete("media/:id") async deleteProductMedia(@Param("id") id: string) { await this.media.delete(requirePathUuid(id)); return { data: { deleted: true } }; }
  @Post("products/:productId/variants") async createVariant(@Param("productId") id: string,@Body(dtoBody(CreateVariantDto)) body: CreateVariantDto) { const { expectedProductRevision, ...input } = body; return { data: await this.catalogue.adminVariantCreate(requirePathUuid(id),bodyRecord(input),expectedProductRevision) }; }
  @Get("variants/:id") async variant(@Param("id") id: string) { return { data: await this.catalogue.adminVariant(requirePathUuid(id)) }; }
  @Put("variants/:id") async updateVariant(@Param("id") id: string,@Body(dtoBody(UpdateVariantDto)) body: UpdateVariantDto) { const { expectedRevision, ...patch } = body; return { data: await this.catalogue.adminVariantUpdate(requirePathUuid(id),bodyRecord(patch),expectedRevision) }; }
}

export function parseCatalogueQuery(input: unknown,allowed: readonly string[]): Record<string,string> {
  if(typeof input!=="object"||input===null||Array.isArray(input)) throw new BadRequestException();
  const values=input as Record<string,unknown>;
  const out: Record<string,string> = {};
  for (const [key,value] of Object.entries(values)) {
    if(!allowed.includes(key)) throw new BadRequestException();
    if(typeof value!=="string") throw new BadRequestException();
    out[key]=value;
  }
  return out;
}

function requirePathUuid(value:string):string { if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new BadRequestException(); return value; }
function bodyRecord(value:object):Record<string,unknown> { return value as Record<string,unknown>; }
