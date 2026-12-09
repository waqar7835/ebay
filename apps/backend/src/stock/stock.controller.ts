import { Body, Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth } from "@nestjs/swagger";
import type { TopProductsPeriod } from "@ebay-order-management/shared";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import type { JwtPayload } from "../auth/jwt.strategy";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { resolveCompanyId } from "../common/company-scope.util";
import { parsePaging } from "../common/pagination.util";
import { CreateStockMovementDto } from "./dto/stock-movement.dto";
import { StockService } from "./stock.service";

/** Stock history and sales trends (decided 2026-12-09); access is checked per product in StockService. */
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("stock")
export class StockController {
  constructor(private readonly stockService: StockService) {}

  /** "Add stock" / "Remove stock" on a product or variation at one 3PL. */
  @Post("movements")
  add(@CurrentUser() user: JwtPayload, @Body() dto: CreateStockMovementDto, @Query("companyId") companyId?: string) {
    return this.stockService.addMovement(resolveCompanyId(user, companyId), user, dto);
  }

  /** The 10 best sellers by units for the period (MONTH / 3M / 6M / 12M / ALL). */
  @Get("top-products")
  topProducts(@CurrentUser() user: JwtPayload, @Query("period") period?: TopProductsPeriod, @Query("companyId") companyId?: string) {
    return this.stockService.topProducts(resolveCompanyId(user, companyId), user, period ?? "3M");
  }

  /** The movements of a product family (`:id` = the main product or any variation), newest first, paged. */
  @Get("products/:id/movements")
  movements(
    @CurrentUser() user: JwtPayload,
    @Param("id") id: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("threePlId") threePlId?: string,
    @Query("productId") productId?: string,
    @Query("companyId") companyId?: string,
  ) {
    const paging = parsePaging(page ?? "1", pageSize)!;
    return this.stockService.movements(resolveCompanyId(user, companyId), user, id, paging, {
      threePlId: threePlId || undefined,
      productId: productId || undefined,
    });
  }

  /** Units sold per month for the family (managers and the product's Stock Owner). */
  @Get("products/:id/sales")
  sales(@CurrentUser() user: JwtPayload, @Param("id") id: string, @Query("months") months?: string, @Query("companyId") companyId?: string) {
    return this.stockService.sales(resolveCompanyId(user, companyId), user, id, Number(months ?? 12));
  }
}
