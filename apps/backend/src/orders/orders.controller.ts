import {
  BadRequestException,
  Body,
  ForbiddenException,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Role, type OrderStatus } from "@ebay-order-management/shared";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { RolesGuard } from "../common/guards/roles.guard";
import { PermissionsGuard } from "../common/guards/permissions.guard";
import { RequirePermission } from "../common/decorators/permission.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { resolveCompanyId } from "../common/company-scope.util";
import { parsePaging } from "../common/pagination.util";
import { PDF_TYPES, multerUploadOptions, privateUploadRef } from "../uploads/uploads.util";
import type { JwtPayload } from "../auth/jwt.strategy";
import { OrdersService } from "./orders.service";
import { CreateOrderDto } from "./dto/create-order.dto";
import { UpdateOrderDto } from "./dto/update-order.dto";
import { UpdateOrderStatusDto } from "./dto/update-status.dto";
import { BulkUpdateOrderStatusDto } from "./dto/bulk-update-status.dto";
import { DropshipBuyPriceDto } from "./dto/dropship-buy-price.dto";
import { ThreePlFulfillmentDto } from "./dto/three-pl-fulfillment.dto";
import { PrintLabelsDto } from "./dto/print-labels.dto";
import { ResyncPricesDto } from "./dto/resync-prices.dto";
import { CreateExternalOrderDto } from "./dto/create-external-order.dto";

@ApiTags("orders")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Controller("orders")
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  list(
    @CurrentUser() user: JwtPayload,
    @Query("companyId") companyId?: string,
    @Query("accountHolderId") accountHolderId?: string,
    @Query("threePlId") threePlId?: string,
    @Query("status") status?: OrderStatus,
    @Query("startDate") startDate?: string,
    @Query("endDate") endDate?: string,
    @Query("orderRef") orderRef?: string,
    // Sending either returns one page ({ data, total, page, pageSize, statusCounts }) instead of the whole list.
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
  ) {
    return this.ordersService.list(
      resolveCompanyId(user, companyId),
      user,
      { orderRef, accountHolderId, threePlId, status, startDate, endDate },
      parsePaging(page, pageSize),
    );
  }

  /**
   * Bulk status change from the portal orders list (managers, and 3PLs for their own PROCESSING -> SHIPPED moves;
   * access is checked in the service). Declared before ":id" routes so "status" isn't read as an id.
   */
  @Patch("status")
  bulkUpdateStatus(
    @CurrentUser() user: JwtPayload,
    @Body() dto: BulkUpdateOrderStatusDto,
    @Query("companyId") companyId?: string,
  ) {
    return this.ordersService.bulkUpdateStatus(resolveCompanyId(user, companyId), user, dto);
  }

  /**
   * Which products the Account Holder owns (priced at cost on new order lines; decided 2026-11-19) — for the order
   * form's profit estimate.
   */
  @Get("owned-products")
  @RequirePermission("canManageOrders")
  ownedProducts(
    @CurrentUser() user: JwtPayload,
    @Query("accountHolderId") accountHolderId: string,
    @Query("companyId") companyId?: string,
  ) {
    if (!accountHolderId) throw new BadRequestException("accountHolderId is required");
    return this.ordersService
      .ownedProductIds(resolveCompanyId(user, companyId), accountHolderId)
      .then((productIds) => ({ productIds }));
  }

  /**
   * A STOCK 3PL prints the labels of many of its orders at once: one merged PDF, and the PROCESSING ones move to
   * SHIPPED (decided 2026-12-09; checked in the service). Before ":id" routes.
   */
  @Post("shipping-labels/print")
  printLabels(@CurrentUser() user: JwtPayload, @Body() dto: PrintLabelsDto, @Query("companyId") companyId?: string) {
    return this.ordersService.printLabels(resolveCompanyId(user, companyId), user, dto.orderIds);
  }

  /** "Resync prices" on many orders (Admin / partners only, checked in the service). Before ":id" routes. */
  @Post("resync-prices")
  resyncPrices(@CurrentUser() user: JwtPayload, @Body() dto: ResyncPricesDto, @Query("companyId") companyId?: string) {
    return this.ordersService.resyncPrices(resolveCompanyId(user, companyId), user, dto.orderIds);
  }

  /** "Resync prices" on one order; refused (not skipped) when it can't be resynced. Returns the updated order. */
  @Post(":id/resync-prices")
  async resyncOrderPrices(@CurrentUser() user: JwtPayload, @Param("id") id: string, @Query("companyId") companyId?: string) {
    const scopedCompanyId = resolveCompanyId(user, companyId);
    const { skipped } = await this.ordersService.resyncPrices(scopedCompanyId, user, [id]);
    if (skipped.length) {
      throw new BadRequestException(
        skipped[0].reason === "on an invoice"
          ? "This order is on an invoice and can't be changed — delete that invoice first"
          : "Orders placed by an External user can't be resynced",
      );
    }
    return this.ordersService.getForRequester(scopedCompanyId, user, id);
  }

  /** An External buyer's order, paid from its credit (decided 2026-12-09; access checked in the service). */
  @Post("external")
  createExternal(@CurrentUser() user: JwtPayload, @Body() dto: CreateExternalOrderDto) {
    return this.ordersService.createExternal(resolveCompanyId(user), user, dto);
  }

  @Get(":id")
  get(@CurrentUser() user: JwtPayload, @Param("id") id: string, @Query("companyId") companyId?: string) {
    return this.ordersService.getForRequester(resolveCompanyId(user, companyId), user, id);
  }

  @Post()
  @RequirePermission("canManageOrders")
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateOrderDto, @Query("companyId") companyId?: string) {
    return this.ordersService.create(resolveCompanyId(user, companyId), dto, user);
  }

  @Patch(":id")
  @RequirePermission("canManageOrders")
  async update(
    @CurrentUser() user: JwtPayload,
    @Param("id") id: string,
    @Body() dto: UpdateOrderDto,
    @Query("companyId") companyId?: string,
  ) {
    const scopedCompanyId = resolveCompanyId(user, companyId);
    const { stockWarnings } = await this.ordersService.update(scopedCompanyId, id, dto, user);
    const order = await this.ordersService.getForRequester(scopedCompanyId, user, id);
    // Lines whose stock couldn't move because their 3PL is no longer on the product.
    return stockWarnings.length ? { ...order, stockWarnings } : order;
  }

  @Patch(":id/dropship-buy-price")
  setDropshipBuyPrice(
    @CurrentUser() user: JwtPayload,
    @Param("id") id: string,
    @Body() dto: DropshipBuyPriceDto,
    @Query("companyId") companyId?: string,
  ) {
    return this.ordersService.setDropshipBuyPrice(resolveCompanyId(user, companyId), user, id, dto.itemId, dto.buyTotal);
  }

  @Patch(":id/three-pl")
  updateThreePlFulfillment(
    @CurrentUser() user: JwtPayload,
    @Param("id") id: string,
    @Body() dto: ThreePlFulfillmentDto,
    @Query("companyId") companyId?: string,
  ) {
    return this.ordersService.updateThreePlFulfillment(resolveCompanyId(user, companyId), user, id, dto);
  }

  @Patch(":id/status")
  updateStatus(
    @CurrentUser() user: JwtPayload,
    @Param("id") id: string,
    @Body() dto: UpdateOrderStatusDto,
    @Query("companyId") companyId?: string,
  ) {
    return this.ordersService.updateStatus(resolveCompanyId(user, companyId), user, id, dto);
  }

  /** The label file (no longer public): managers and the order's 3PL, checked in the service. */
  @Get(":id/shipping-label")
  async shippingLabel(@CurrentUser() user: JwtPayload, @Param("id") id: string, @Query("companyId") companyId?: string) {
    const { buffer, contentType } = await this.ordersService.shippingLabel(resolveCompanyId(user, companyId), user, id);
    return new StreamableFile(buffer, { type: contentType, disposition: "inline" });
  }

  /**
   * Managers need canManageOrders; an External buyer may upload the label of its own order (checked in the service).
   * A PENDING stock order moves to PROCESSING once it has its label.
   */
  @Post(":id/shipping-label")
  @UseInterceptors(
    FileInterceptor(
      "shippingLabel",
      multerUploadOptions("shipping-labels", { types: PDF_TYPES, typeError: "Shipping label must be a PDF file" }),
    ),
  )
  async uploadShippingLabel(
    @CurrentUser() user: JwtPayload,
    @Param("id") id: string,
    @UploadedFile() file: Express.Multer.File,
    @Query("companyId") companyId?: string,
  ) {
    if (!file) throw new BadRequestException("Shipping label file is required");
    await this.assertCanUploadLabel(user);
    return this.ordersService.uploadShippingLabel(
      resolveCompanyId(user, companyId),
      user,
      id,
      privateUploadRef("shipping-labels", file.filename),
    );
  }

  private async assertCanUploadLabel(user: JwtPayload) {
    // Only an External-only account skips the manager check (the service then limits it to its own orders); a Staff
    // account that is also External still needs canManageOrders.
    const externalOnly =
      user.realm === "portal" &&
      user.roles.includes(Role.EXTERNAL_BUYER) &&
      !user.roles.some((r) => [Role.ADMIN, Role.STAFF, Role.ACCOUNT_HOLDER, Role.STOCK_OWNER, Role.THREE_PL].includes(r));
    if (externalOnly) return;
    if (!(await this.ordersService.canManageOrders(user))) throw new ForbiddenException("You do not have permission to perform this action");
  }
}
