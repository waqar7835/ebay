import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { PRODUCT_MAX_IMAGES, type ProductFulfillmentType } from "@ebay-order-management/shared";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { RolesGuard } from "../common/guards/roles.guard";
import { PermissionsGuard } from "../common/guards/permissions.guard";
import { RequirePermission } from "../common/decorators/permission.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { resolveCompanyId } from "../common/company-scope.util";
import { parsePaging } from "../common/pagination.util";
import { IMAGE_TYPES, multerUploadOptions, publicUploadUrl } from "../uploads/uploads.util";
import type { JwtPayload } from "../auth/jwt.strategy";
import { ProductsService } from "./products.service";
import { StockLedgerService } from "../stock/stock-ledger.service";
import { CreateProductDto, SetProductImagesDto, UpdateProductDto, SetResaleDto } from "./dto/product.dto";

@ApiTags("products")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Controller("products")
export class ProductsController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly stockLedger: StockLedgerService,
  ) {}

  @Get()
  list(
    @CurrentUser() user: JwtPayload,
    @Query("companyId") companyId?: string,
    @Query("stockOwnerId") stockOwnerId?: string,
    @Query("fulfillmentType") fulfillmentType?: ProductFulfillmentType,
    @Query("title") title?: string,
    @Query("sku") sku?: string,
    // Products held at this 3PL (ignored for a 3PL, who only ever sees its own).
    @Query("threePlId") threePlId?: string,
    // Sending either returns { data, total, page, pageSize } instead of the whole list.
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
  ) {
    return this.productsService.list(
      resolveCompanyId(user, companyId),
      user,
      { stockOwnerId, fulfillmentType, title, sku, threePlId },
      parsePaging(page, pageSize),
    );
  }

  @Get(":id")
  get(@CurrentUser() user: JwtPayload, @Param("id") id: string, @Query("companyId") companyId?: string) {
    return this.productsService.getWithCurrency(resolveCompanyId(user, companyId), user, id);
  }

  @Post()
  @RequirePermission("canManageStock")
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateProductDto, @Query("companyId") companyId?: string) {
    return this.createAs(user, dto, companyId);
  }

  @Patch(":id")
  @RequirePermission("canManageStock")
  update(
    @CurrentUser() user: JwtPayload,
    @Param("id") id: string,
    @Body() dto: UpdateProductDto,
    @Query("companyId") companyId?: string,
  ) {
    return this.updateAs(user, id, dto, companyId);
  }

  /** The products list's "Resale" switch (decided 2026-12-09). */
  @Patch(":id/resale")
  @RequirePermission("canManageStock")
  setResale(
    @CurrentUser() user: JwtPayload,
    @Param("id") id: string,
    @Body() dto: SetResaleDto,
    @Query("companyId") companyId?: string,
  ) {
    return this.productsService.setResale(resolveCompanyId(user, companyId), id, dto.resaleEnabled);
  }

  /**
   * Replaces the product's whole image gallery in one request. `layout` is a JSON array giving the
   * final order: each entry is either an already-saved URL of this product or `"new:<i>"` pointing
   * at the i-th uploaded file in `images`. The first entry becomes the cover.
   */
  @Put(":id/images")
  @RequirePermission("canManageStock")
  @UseInterceptors(FilesInterceptor("images", PRODUCT_MAX_IMAGES, multerUploadOptions("products", { types: IMAGE_TYPES, typeError: "Product images must be JPEG, PNG or WebP" })))
  setImages(
    @CurrentUser() user: JwtPayload,
    @Param("id") id: string,
    @Body() dto: SetProductImagesDto,
    @UploadedFiles() files: Express.Multer.File[] = [],
    @Query("companyId") companyId?: string,
  ) {
    return this.productsService.setImages(
      resolveCompanyId(user, companyId),
      id,
      dto.layout,
      files.map((f) => publicUploadUrl("products", f.filename)),
    );
  }

  /** The saving user is recorded on the stock movements the save makes (initial stock, a 3PL taken off). */
  private async createAs(user: JwtPayload, dto: CreateProductDto, companyId?: string) {
    return this.productsService.create(resolveCompanyId(user, companyId), dto, await this.stockLedger.actorOf(user));
  }

  private async updateAs(user: JwtPayload, id: string, dto: UpdateProductDto, companyId?: string) {
    return this.productsService.update(resolveCompanyId(user, companyId), id, dto, await this.stockLedger.actorOf(user));
  }
}
